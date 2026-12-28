import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, read, skip, one, PC } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261221510000_node_caps_cloud_presence.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const prev = read('20261215080000_perm_req_window_ask.sql')
const boot = () => bootBase(f => f <= F)
const body = sql => sql.match(/create or replace function public\.asn_relay_set_node_caps[\s\S]*?\$function\$;/)[0]
const keysIn = sql => [...body(sql).match(/v_k not in \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1])
const edgeKeys = () => [...fs.readFileSync(new URL('../functions/_shared/asn_presence.ts', import.meta.url), 'utf8').match(/CAPS_KEYS = \[([^\]]*)\]/)[1].matchAll(/"([a-z_]+)"/g)].map(m => m[1])
const caps = (db, c) => one(db, `public.asn_relay_set_node_caps($1, $2::jsonb)`, [PC, JSON.stringify(c)])
const stored = async db => (await db.query(`select caps from relay.nodes where id = $1`, [PC])).rows[0].caps

test('靜態：只加一個鍵、其餘逐字不動、回復檔還原上一版、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261221510000_')).length, 1)
  assert.equal(body(mig), body(prev).replace("('login_phone', 'ask_serve', 'ask_show')", "('login_phone', 'ask_serve', 'ask_show', 'cloud_presence')"))
  assert.equal(body(down), body(prev))
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), ['public.asn_relay_set_node_caps'])
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /--/)
    assert.match(sql, /grant execute on function public\.asn_relay_set_node_caps\(text, jsonb\) to service_role;/)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
  }
})

test('Edge 的 CAPS_KEYS 與全部 migration 套完的資料庫白名單鍵集合一致，只加一邊就紅', { skip }, async () => {
  const db = await bootBase(() => true)
  const def = (await db.query(`select pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure) d`)).rows[0].d
  assert.deepEqual(keysIn(`${def.trim().toLowerCase()};`).sort(), [...edgeKeys()].sort())
})

test('實跑：cloud_presence 收得進來並存起來，舊三個鍵照常', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, { cloud_presence: 1 }), { ok: true })
  assert.deepEqual(await stored(db), { cloud_presence: 1 })
  assert.deepEqual(await caps(db, { login_phone: 2, ask_serve: 1, ask_show: 2 }), { ok: true })
  assert.deepEqual(await stored(db), { login_phone: 2, ask_serve: 1, ask_show: 2 })
})

test('實跑：不認得的鍵與壞值仍回 bad_request', { skip }, async () => {
  const db = await boot()
  for (const bad of [{ evil: 1 }, { cloud_presence: 0 }, { cloud_presence: 100 }, { cloud_presence: 'x' }, { cloud_presence: 1.5 }]) {
    assert.deepEqual(await caps(db, bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
})

test('實跑：回復檔套上去後 cloud_presence 又被擋；再套新版回來', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.deepEqual(await caps(db, { cloud_presence: 1 }), { error: 'bad_request' })
  await db.exec(mig)
  assert.deepEqual(await caps(db, { cloud_presence: 1 }), { ok: true })
})
