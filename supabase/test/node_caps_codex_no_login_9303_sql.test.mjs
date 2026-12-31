import { closeAtEnd } from './_pglite_close.mjs'
import { PC, boot, files, one, read, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseNodeCaps } from '../functions/_shared/asn_presence.ts'

closeAtEnd()
const F = '20261231090000_node_caps_codex_no_login.sql'
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const CAPS = 'public.asn_relay_set_node_caps(text, jsonb)'
const defOf = db => one(db, 'pg_get_functiondef($1::regprocedure)', [CAPS])
const aclOf = async db => (await db.query('select proacl::text r from pg_proc where oid = $1::regprocedure', [CAPS])).rows[0].r
const caps = (db, c) => one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, JSON.stringify(c)])
const kept = async db => (await db.query('select caps from relay.nodes where id = $1', [PC])).rows[0].caps
const TOLD = parseNodeCaps({ login_phone: 1, codex_no_login: 1 })

test('#9303 靜態：版本號沒撞；在交易裡；不整支重寫、不動權限、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /create\s+or\s+replace\s+function|grant |revoke |--|\/\*/i)
  }
})

test('#9303 實跑：套用前不收、套用後收得下；其他部分逐字不動；重套不變；回復後拿掉這一項、其他能力都在', { skip }, async () => {
  const db = await boot(f => f < F)
  const before = [await defOf(db), await aclOf(db)]
  assert.deepEqual(await caps(db, TOLD), { error: 'bad_request' })
  await db.exec(mig)
  const now = await defOf(db)
  assert.equal(now.replace("'codex_no_login', ", ''), before[0])
  assert.equal(await aclOf(db), before[1])
  assert.deepEqual(await caps(db, TOLD), { ok: true })
  assert.deepEqual(await kept(db), { login_phone: 1, codex_no_login: 1 })
  await db.exec(mig)
  assert.equal(await defOf(db), now)
  await db.exec(down)
  assert.equal(await defOf(db), before[0])
  assert.deepEqual(await kept(db), { login_phone: 1 })
  await db.exec(down)
  assert.equal(await defOf(db), before[0])
})

test('#9303 實跑：函式和預期不同就停下來，不亂改', { skip }, async () => {
  const db = await boot(f => f < F)
  const changed = (await defOf(db)).replace("'login_minimax', 'ask_show'", "'login_minimax', 'ask_here', 'ask_show'")
  await db.exec(changed)
  await assert.rejects(db.exec(mig), /節點能力的內容和預期不同/)
})
