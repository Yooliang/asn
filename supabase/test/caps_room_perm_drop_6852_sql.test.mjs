import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, read, skip, one, PC } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261229080100_caps_room_perm_drop.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const boot = () => bootBase(() => true)
const caps = (db, c) => one(db, `public.asn_relay_set_node_caps($1, $2::jsonb)`, [PC, JSON.stringify(c)])
const stored = async db => (await db.query(`select caps from relay.nodes where id = $1`, [PC])).rows[0].caps

test('靜態：只有這一支 migration、沒有註釋、回復檔存在', () => {
  assert.equal(files.filter(f => f.startsWith('20261229080100_')).length, 1)
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--/)
  const edge = fs.readFileSync(new URL('../functions/_shared/asn_presence.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(edge.match(/CAPS_KEYS = \[([^\]]*)\]/)[1], /room_perm/)
})

test('實跑：舊版送 room_perm 照收不記、不回錯，其餘鍵照常存', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, { room_perm: 1, dm_sync: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { dm_sync: 1 })
  assert.deepEqual(await caps(db, { room_perm: 1 }), { ok: true })
  assert.deepEqual(await stored(db), {})
  assert.deepEqual(await caps(db, { room_perm: 'x', dm_sync: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { dm_sync: 1 })
  assert.deepEqual(await caps(db, { login_phone: 2, cloud_presence: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { login_phone: 2, cloud_presence: 1 })
})

test('實跑：不認得的鍵與壞值仍回 bad_request', { skip }, async () => {
  const db = await boot()
  for (const bad of [{ evil: 1 }, { dm_sync: 0 }, { dm_sync: 'x' }, { room_perm: 1, evil: 1 }]) {
    assert.deepEqual(await caps(db, bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
})

test('實跑：回復檔套上去後 room_perm 又存得進來；再套新版又照收不記', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.deepEqual(await caps(db, { room_perm: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { room_perm: 1 })
  await db.exec(mig)
  assert.deepEqual(await caps(db, { room_perm: 1, dm_sync: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { dm_sync: 1 })
})
