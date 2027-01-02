import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, P, S } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20270102063000_usage_login_kind.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const FNS = ['relay.partner_usage_json', 'public.asn_relay_partner_usage_put', 'relay.partner_account']
const fnOf = (sql, name) => {
  const s = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', s))
}
const boot = () => bootBase(f => f <= F)
const put = (db, list) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [PC, JSON.stringify(list)])
const u = extra => ({ session_id: S(1), new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const usageOf = db => one(db, `relay.partner_usage_json($1)`, [P(1)])
const withEngine = (db, engine) => sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1), engine }])

test('靜態：只加一個可空欄位、只重寫三支函式；回復檔換回上一版並拿掉欄位；權限不變', () => {
  assert.equal(files.filter(f => f.startsWith('20270102063000_')).length, 1)
  assert.match(mig, /add column if not exists usage_login text;/)
  for (const sql of [mig, down]) {
    assert.deepEqual([...sql.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), FNS)
    assert.equal((sql.match(/^revoke all on function [^;]+ from public, anon, authenticated;$/gm) ?? []).length, 3)
    assert.deepEqual(sql.match(/^grant [^;]+;$/gm), ['grant execute on function public.asn_relay_partner_usage_put(text, jsonb) to service_role;'])
    assert.doesNotMatch(sql, /--/)
  }
  for (const name of FNS) assert.equal(fnOf(down, name), fnOf(read(files.filter(f => f < F && read(f).includes(`create or replace function ${name}(`)).at(-1)), name), name)
  assert.ok(down.indexOf('drop column if exists usage_login') > down.lastIndexOf('create or replace function'))
})

test('實跑：pi 夥伴的訂閱或金鑰收得進、名單帶得出；沒送的保留上一次，換了就更新', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'pi')
  await put(db, [u()])
  assert.equal((await usageOf(db)).login, null)
  await put(db, [u({ login: 'key' })])
  assert.equal((await usageOf(db)).login, 'key')
  assert.equal((await put(db, [u({ new_tokens: 2000 })])).written, 1)
  assert.equal((await usageOf(db)).login, 'key')
  await put(db, [u({ login: 'key' })])
  assert.equal((await put(db, [u({ login: 'plan' })])).written, 1)
  assert.equal((await usageOf(db)).login, 'plan')
  assert.equal((await put(db, [u({ login: 'plan' })])).unchanged, 1)
  for (const bad of ['oauth', '', null, true, 1, {}]) {
    assert.equal((await put(db, [u({ login: bad })])).dropped, undefined, JSON.stringify(bad))
    assert.equal((await usageOf(db)).login, 'plan')
  }
})

test('實跑：Claude、Codex 自己的程式不帶這一欄', { skip }, async () => {
  for (const engine of ['claude', 'codex']) {
    const db = await boot()
    await withEngine(db, engine)
    await put(db, [u({ login: 'key' })])
    assert.equal('login' in (await usageOf(db)), false, engine)
  }
})

test('實跑：回復檔套得上，再套新版也可以', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'pi')
  await put(db, [u({ login: 'key' })])
  await db.exec(down)
  assert.equal('login' in (await usageOf(db)), false)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and column_name = 'usage_login'`))[0].c, 0)
  await db.exec(mig)
  assert.equal((await put(db, [u({ login: 'plan' })])).written, 1)
  assert.equal((await usageOf(db)).login, 'plan')
})
