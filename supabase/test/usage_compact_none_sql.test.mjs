import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, P, S, T1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261219010000_usage_compact_none.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const boot = () => bootBase(f => f <= F)
const bootOld = () => bootBase(f => f < F)
const put = (db, list, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(list)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const usageOf = (db, pid = P(1)) => one(db, `relay.partner_usage_json($1)`, [pid])
const withPartner = async db => { await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1) }]) }

test('靜態：只加一個可空欄位、只重寫兩支函式、回復檔最後拿掉欄位、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261219010000_')).length, 1)
  assert.match(mig, /add column if not exists usage_compact_none boolean/)
  assert.equal([...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]).join(','), 'relay.partner_usage_json,public.asn_relay_partner_usage_put')
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--/)
  assert.ok(down.indexOf('drop column if exists usage_compact_none') > down.lastIndexOf('create or replace function'))
})

test('實跑：compact_none 的列，名單用量不帶 compact 與 compact_limit（#5083）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1), { compact: 3, compact_limit: 4 })])
  assert.equal((await usageOf(db)).compact, 3)
  const { compact: _c, ...noneRow } = u(S(1), { compact_none: true })
  assert.deepEqual(await put(db, [noneRow]), { ok: true, written: 1, unchanged: 0 })
  const after = await usageOf(db)
  assert.equal('compact' in after, false)
  assert.equal('compact_limit' in after, false)
  assert.equal(after.total, 1200)
})

test('實跑：舊版用戶端不送標記行為不變，compact 為 null 照舊帶鍵（#5083）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1), { compact: null })])
  const after = await usageOf(db)
  assert.equal('compact' in after, true)
  assert.equal(after.compact, null)
  assert.equal('compact_limit' in after, true)
})

test('實跑：不帶標記的一樣列再送是 no-op，節流不失效（#5083）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  assert.deepEqual(await put(db, [u(S(1))]), { ok: true, written: 1, unchanged: 0 })
  assert.deepEqual(await put(db, [u(S(1))]), { ok: true, written: 0, unchanged: 1 })
})

test('實跑：標記之後舊版列回來，壓縮鍵照舊出現（#5083）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  const { compact: _c, ...noneRow } = u(S(1), { compact_none: true })
  await put(db, [noneRow])
  assert.equal('compact' in (await usageOf(db)), false)
  await put(db, [u(S(1), { compact: 1, new_tokens: 1100 })])
  assert.equal((await usageOf(db)).compact, 1)
})

test('實跑：舊程式不認標記、照舊帶 compact 鍵（驗證新測試在舊程式上會紅）', { skip }, async () => {
  const db = await bootOld()
  await withPartner(db)
  const { compact: _c, ...noneRow } = u(S(1), { compact_none: true })
  await put(db, [noneRow])
  assert.equal('compact' in (await usageOf(db)), true)
})

test('實跑：回復檔套得上、欄位拿掉；再套新版也可以', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  const { compact: _c, ...noneRow } = u(S(1), { compact_none: true })
  await put(db, [noneRow])
  await db.exec(down)
  assert.equal('compact' in (await usageOf(db)), true)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partner_sessions' and column_name = 'usage_compact_none'`))[0].c, 0)
  await db.exec(mig)
  await put(db, [noneRow])
  assert.equal('compact' in (await usageOf(db)), false)
})
