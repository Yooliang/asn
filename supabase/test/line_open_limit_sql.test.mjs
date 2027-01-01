import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const BASE = '20261221610000_line_identities.sql'
const F = '20261227410000_line_open_limit.sql'
const base = readMigration(BASE)
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const H = c => c.repeat(64)
const FN = 'public.asn_relay_line_login_hit'
const body = sql => sql.slice(sql.indexOf(`create or replace function ${FN}(`), sql.indexOf('$function$;', sql.indexOf(`create or replace function ${FN}(`)))
const OK = { ok: true }
const OFTEN = { error: 'line_too_often' }

async function boot() {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().filter(x => x <= BASE).map(f => runnable(readMigration(f))), runnable(mig)]))
  const hit = async (line, ip = 'a', ipMax = 600, lineMax = 10) => (await db.query(`select ${FN}($1, $2, $3, $4) r`, [H(ip), line && H(line), ipMax, lineMax])).rows[0].r
  const pass = seconds => db.query(`update relay.line_login_hits set at = at - make_interval(secs => $1)`, [seconds])
  const open = async (line, n) => { for (let i = 0; i < n; i++) assert.deepEqual(await hit(line), OK, `第 ${i + 1} 次`) }
  return { db, hit, pass, open }
}

test('#7802 靜態：只換這一支函式、只授權 service_role；回復檔換回原本的內容', () => {
  assert.equal(body(down), body(base))
  for (const sql of [mig, down]) {
    assert.deepEqual([...sql.matchAll(/create or replace function (\S+)\(/g)].map(m => m[1]), [FN])
    assert.ok(sql.includes(`revoke all on function ${FN}(text, text, integer, integer) from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${FN}(text, text, integer, integer) to service_role;`))
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)|alter table|create table/)
  }
})

test('#7802 五分鐘內 10 次都進得去，第 11 次擋；別的客人不受影響', { skip }, async () => {
  const { hit, open } = await boot()
  await open('1', 10)
  assert.deepEqual(await hit('1'), OFTEN)
  assert.deepEqual(await hit('2'), OK)
})

test('#7802 一小時打開 24 次、沒有太密，每次都進得去', { skip }, async () => {
  const { hit, pass } = await boot()
  for (let i = 0; i < 24; i++) {
    assert.deepEqual(await hit('1'), OK, `第 ${i + 1} 次`)
    await pass(150)
  }
})

test('#7802 被擋以後一直重試不加時間：從被擋那一刻起滿五分鐘就進得去，次數重新算', { skip }, async () => {
  const { hit, pass, open } = await boot()
  await open('1', 10)
  assert.deepEqual(await hit('1'), OFTEN)
  for (let i = 0; i < 29; i++) {
    await pass(10)
    assert.deepEqual(await hit('1'), OFTEN, `過了 ${(i + 1) * 10} 秒`)
  }
  await pass(11)
  await open('1', 10)
  assert.deepEqual(await hit('1'), OFTEN)
})

test('#7802 十次分散在快五分鐘裡，擋的時候還是擋滿五分鐘', { skip }, async () => {
  const { hit, pass, open } = await boot()
  await open('1', 9)
  await pass(280)
  await open('1', 1)
  assert.deepEqual(await hit('1'), OFTEN)
  await pass(200)
  assert.deepEqual(await hit('1'), OFTEN, '最早九次已經超過五分鐘，還在擋')
  await pass(101)
  assert.deepEqual(await hit('1'), OK)
})

test('#7802 每個 IP 一小時的上限照舊：被擋的那幾次也算在 IP 上，回的是另一種代碼', { skip }, async () => {
  const { db, hit } = await boot()
  for (let i = 0; i < 3; i++) await hit('1', 'a', 5, 2)
  assert.deepEqual(await hit('1', 'a', 5, 2), OFTEN)
  assert.deepEqual(await hit(null, 'a', 5, 2), OK)
  assert.deepEqual(await hit(null, 'a', 5, 2), { error: 'rate_limited' })
  assert.deepEqual(await hit(null, 'b', 5, 2), OK)
  assert.equal((await db.query('select count(*)::int n from relay.line_login_hits where line_hash = $1', [H('1')])).rows[0].n, 3)
})
