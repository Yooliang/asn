import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, read, skip, one, T1, PC, PC2 } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261225010000_node_resident.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const CAPS_BEFORE = read('20261221930000_room_member_perm_read.sql')
const LIST_BEFORE = read('20261221500000_presence_kind_update_state.sql')
const body = (sql, name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$function\\$;`, 'i'))[0]
const CLOUD = PC2
const boot = async () => {
  const db = await bootBase(f => f <= F)
  await db.query(`update relay.nodes set kind = 'cloud' where id = $1`, [CLOUD])
  return db
}
const caps = (db, node, c) => one(db, `public.asn_relay_set_node_caps($1, $2::jsonb)`, [node, JSON.stringify(c)])
const row = async (db, node) => (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(n => n.id === node)

test('靜態：兩支函式只多了這個值，回復檔還原上一版，沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261225010000_')).length, 1)
  assert.equal(body(down, 'asn_relay_set_node_caps'), body(CAPS_BEFORE, 'asn_relay_set_node_caps'))
  assert.equal(body(down, 'asn_relay_list'), body(LIST_BEFORE, 'asn_relay_list'))
  assert.equal(
    body(mig, 'asn_relay_set_node_caps').replace(", 'residency')", ')').replace(/ {2}if \(p_caps ->> 'residency'\)[\s\S]*? {2}end if;\n/, ''),
    body(CAPS_BEFORE, 'asn_relay_set_node_caps'))
  assert.equal(
    body(mig, 'asn_relay_list').replace(/ \|\| case when n\.kind = 'cloud' and n\.resident is not null then [^\n]*? else '\{\}'::jsonb end order by n\.id/, ' order by n.id'),
    body(LIST_BEFORE, 'asn_relay_list'))
  assert.match(down, /drop column if exists resident;/)
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
  }
})

test('實跑：從沒回報過的節點，名單沒有這一欄', { skip }, async () => {
  const db = await boot()
  assert.equal('resident' in await row(db, CLOUD), false)
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1 }), { ok: true })
  assert.equal('resident' in await row(db, CLOUD), false)
})

test('實跑：回報工作時才在，離線很久之後名單仍讀得到，在線判斷不變', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1, residency: 2 }), { ok: true })
  await db.query(`update relay.nodes set caps_at = now() - interval '9 days', last_seen_at = now() - interval '9 days' where id = $1`, [CLOUD])
  const n = await row(db, CLOUD)
  assert.equal(n.resident, false)
  assert.equal(n.online, false)
  assert.equal(n.presence, 'idle')
})

test('實跑：改報常駐值就換，沒帶這個鍵或帶了不認得的值就留著上次的', { skip }, async () => {
  const db = await boot()
  await caps(db, CLOUD, { cloud_presence: 1, residency: 2 })
  await caps(db, CLOUD, { cloud_presence: 1 })
  assert.equal((await row(db, CLOUD)).resident, false)
  await caps(db, CLOUD, { cloud_presence: 1, residency: 1 })
  assert.equal((await row(db, CLOUD)).resident, true)
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1, residency: 9 }), { ok: true })
  assert.equal((await row(db, CLOUD)).resident, true)
})

test('實跑：電腦送這個鍵不會被記下來，停用的節點也不記', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, PC, { residency: 2 }), { ok: true })
  assert.equal('resident' in await row(db, PC), false)
  await db.query(`update relay.nodes set kind = 'cloud' where id = $1`, [PC])
  assert.equal('resident' in await row(db, PC), false)
  await db.query(`update relay.nodes set status = 'revoked' where id = $1`, [CLOUD])
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { error: 'not_found' })
  assert.equal((await db.query(`select resident from relay.nodes where id = $1`, [CLOUD])).rows[0].resident, null)
})

test('實跑：壞值整包不收，也不會記到一半', { skip }, async () => {
  const db = await boot()
  for (const bad of [{ residency: 0 }, { residency: '2' }, { residency: true }, { residency: 2, evil: 1 }]) {
    assert.deepEqual(await caps(db, CLOUD, bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.equal('resident' in await row(db, CLOUD), false)
})

test('實跑：回復檔套上去後這個鍵又被擋、名單照舊，再套新版回來', { skip }, async () => {
  const db = await boot()
  await caps(db, CLOUD, { residency: 2 })
  await db.exec(down)
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { error: 'bad_request' })
  assert.equal('resident' in await row(db, CLOUD), false)
  await db.exec(mig)
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { ok: true })
  assert.equal((await row(db, CLOUD)).resident, false)
})
