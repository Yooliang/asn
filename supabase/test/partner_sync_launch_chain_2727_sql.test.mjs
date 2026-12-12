import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, PC, PC2, U1, skip } from './_partner_sync_boot.mjs'
import { handlePartnerSync } from '../functions/_shared/partners.ts'

closeAtEnd()
const chain = JSON.parse(fs.readFileSync(new URL('./fixtures/partner-sync-launch-2727.json', import.meta.url), 'utf8'))
const LAUNCHER = { profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }], cwd_allow: ['C:/x'], launch_model: true, max_per_hour: 200 }

const edgeRpc = db => async (fn, args) => {
  if (fn !== 'asn_relay_partner_sync') return { data: null, error: { message: `這條鏈不該呼叫 ${fn}` } }
  try {
    return { data: await one(db, `public.asn_relay_partner_sync($1, $2::jsonb)`, [args.p_node, JSON.stringify(args.p_windows)]), error: null }
  } catch (e) {
    return { data: null, error: { message: e.message } }
  }
}

const phoneList = async db => (await one(db, `public.asn_relay_partner_list($1::uuid, $2)`, [U1, PC2])).partners

test('共用檔：Rust 測試送出的原文，三輪都在，預留編號與對話編號是固定佔位', () => {
  assert.match(chain.reserved, /^p_[0-9a-f]{20}$/)
  assert.equal(chain.posts.length, 3)
  assert.deepEqual(chain.posts[0], { windows: [] }, '第一輪視窗還沒帶對話編號：整列不上報')
  for (const p of chain.posts.slice(1)) {
    assert.deepEqual(p.windows.map(w => [w.name, w.partner_id, w.session_id]), [[chain.window, chain.reserved, chain.session]])
  }
})

test('#2727 整鏈：手機開窗拿到的預留編號，經電腦實際送出的夥伴同步（照 Edge 的整理）進後台，手機名單上就是同一個編號、只有一列', { skip }, async () => {
  const db = await boot(() => true)
  await db.query(`update relay.nodes set launcher = $1::jsonb where id = $2`, [JSON.stringify(LAUNCHER), PC])
  const launched = await one(db, `public.asn_relay_launch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [PC2, PC, 'claude', chain.window, 'C:/x', null, U1, null, null, null])
  assert.match(launched.partner_id, /^p_[0-9a-f]{20}$/)
  const [cmd] = await one(db, `public.asn_relay_launch_pending($1)`, [PC])
  assert.equal(cmd.name, chain.window)
  assert.equal(cmd.partner_id, launched.partner_id, '電腦取件拿到的就是手機開窗時預留的編號')
  const rpc = edgeRpc(db)
  for (const [i, post] of chain.posts.entries()) {
    const body = JSON.parse(JSON.stringify(post).replaceAll(chain.reserved, cmd.partner_id))
    const res = await handlePartnerSync({ rpc }, { id: PC }, body)
    assert.equal(res.status, 200, `第 ${i + 1} 輪：${JSON.stringify(res.body)}`)
    assert.equal('dropped' in res.body || 'refused' in res.body, false, `第 ${i + 1} 輪沒有被丟或不收的：${JSON.stringify(res.body)}`)
    const mine = (await phoneList(db)).filter(p => p.name === chain.window)
    if (i === 0) {
      assert.deepEqual(mine, [], '第一輪電腦沒上報，手機名單還沒有這一位（不會先出現一個後台另發的編號）')
      continue
    }
    assert.deepEqual(mine.map(p => [p.partner_id, p.node]), [[launched.partner_id, PC]], `第 ${i + 1} 輪手機名單上恰好一列，編號是預留的那一個`)
  }
  const all = await rows(db, `select partner_id, current_name, current_session from relay.partners`)
  assert.deepEqual(all, [{ partner_id: launched.partner_id, current_name: chain.window, current_session: chain.session }], '夥伴表只有這一列，沒有孤兒列')
})
