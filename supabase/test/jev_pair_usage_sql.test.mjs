// jev_pair 次數表與函式（migration 20261207160000_jev_pair_usage.sql，#2780 A）。實跑 PGlite：只套這一支 migration（它只依賴 relay schema 與角色）。
// 計數遞增、本小時節點上限 node_hourly、全域每日上限 daily、不同節點分開計小時、note 累加、表與函式對 anon／authenticated 沒權限。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261207160000_jev_pair_usage.sql'
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n')
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;`)
  await db.exec(read(MIG))
  return db
}
const hit = async (db, node, h = 3, d = 100) => (await db.query(`select public.asn_relay_jev_pair_hit($1, $2, $3) r`, [node, h, d])).rows[0].r
const note = (db, node, v) => db.query(`select public.asn_relay_jev_pair_note($1, $2)`, [node, v])
const rows = async db => (await db.query(`select node_id, n, same_n, diff_n, unsure_n from relay.jev_pair_usage order by node_id`)).rows

test('實跑：計數遞增；本小時節點上限到了回 node_hourly 且不再加', { skip }, async () => {
  const db = await boot()
  assert.deepEqual([await hit(db, 'n1'), await hit(db, 'n1'), await hit(db, 'n1')], ['ok', 'ok', 'ok'])
  assert.equal(await hit(db, 'n1'), 'node_hourly')
  assert.equal(await hit(db, 'n1'), 'node_hourly')
  assert.equal((await rows(db))[0].n, 3)
})

test('實跑：不同節點分開計小時；全域每日上限到了回 daily', { skip }, async () => {
  const db = await boot()
  for (let i = 0; i < 3; i++) assert.equal(await hit(db, 'n1', 3, 5), 'ok')
  assert.equal(await hit(db, 'n1', 3, 5), 'node_hourly')
  assert.equal(await hit(db, 'n2', 3, 5), 'ok')
  assert.equal(await hit(db, 'n2', 3, 5), 'ok')
  assert.equal(await hit(db, 'n2', 3, 5), 'daily', '全域已 5 次')
  assert.equal(await hit(db, 'n3', 3, 5), 'daily')
  assert.deepEqual((await rows(db)).map(r => [r.node_id, r.n]), [['n1', 3], ['n2', 2]])
})

test('實跑：昨天（UTC）的次數不算進今日；上限參數要是正整數', { skip }, async () => {
  const db = await boot()
  await db.exec(`insert into relay.jev_pair_usage(node_id, hour_bucket, n) values ('old', date_trunc('day', now() at time zone 'utc') at time zone 'utc' - interval '1 hour', 50)`)
  assert.equal(await hit(db, 'n1', 3, 5), 'ok')
  for (const [h, d] of [[0, 5], [3, 0], [-1, 5], [null, 5], [3, null]]) {
    await assert.rejects(() => db.query(`select public.asn_relay_jev_pair_hit('n1', $1, $2)`, [h, d]), /bad_argument/)
  }
  await assert.rejects(() => db.query(`select public.asn_relay_jev_pair_hit('', 3, 5)`), /bad_argument/)
})

test('實跑：note 累加 same／diff／unsure；不認得的 verdict 當 unsure；沒計過數的節點不新增列', { skip }, async () => {
  const db = await boot()
  await hit(db, 'n1', 10)
  for (const v of ['same', 'same', 'diff', 'unsure', 'whatever', null]) await note(db, 'n1', v)
  await note(db, 'ghost', 'same')
  assert.deepEqual(await rows(db), [{ node_id: 'n1', n: 1, same_n: 2, diff_n: 1, unsure_n: 3 }])
})

test('實跑：表與兩個函式對 anon／authenticated／public 沒權限，service_role 能執行；表開 RLS', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated'])
    for (const priv of ['select', 'insert', 'update', 'delete'])
      assert.equal((await db.query(`select has_table_privilege($1, 'relay.jev_pair_usage', $2) v`, [role, priv])).rows[0].v, false, `${role} ${priv}`)
  for (const sig of ['public.asn_relay_jev_pair_hit(text, integer, integer)', 'public.asn_relay_jev_pair_note(text, text)']) {
    for (const role of ['anon', 'authenticated', 'public'])
      assert.equal((await db.query(`select has_function_privilege($1, $2, 'execute') v`, [role, sig])).rows[0].v, false, `${role} ${sig}`)
    assert.equal((await db.query(`select has_function_privilege('service_role', $1, 'execute') v`, [sig])).rows[0].v, true, sig)
  }
  assert.equal((await db.query(`select relrowsecurity v from pg_class where oid = 'relay.jev_pair_usage'::regclass`)).rows[0].v, true)
})

// relay/index.ts 的接線順序（#2780）：jev_pair 要在節點驗證（asn_relay_auth）之後、「不在白名單就 404」要在「非 POST 回 405」之前、整段要在附件動作之前。
// 順序錯了，沒登入的人或沒開的環境會看到不同的回應（405 洩漏動作存在），或別的動作搶先接走。這裡讀原始碼固定它。
test('relay/index.ts：jev_pair 段在 asn_relay_auth 之後、pairAllowed（404）在 method_not_allowed（405）之前、在附件動作之前', () => {
  const src = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const at = s => { const i = src.indexOf(s); assert.ok(i >= 0, `relay/index.ts 找不到：${s}`); return i }
  const auth = at('db.rpc("asn_relay_auth"')
  const block = at('if (action === "jev_pair") {')
  // 比對整行（不是找子字串）：註解或字串裡寫了 pairAllowed(me)／method_not_allowed 不會讓這條誤綠
  // 只在 jev_pair 這一段（到它的結尾 `\n  }\n`）裡找，別段同樣的 405 行不能頂替
  const seg = src.slice(block, src.indexOf('\n  }\n', block))
  const allowed = seg.indexOf('\n    if (!pairAllowed(me)) return json(404, { error: "not_found" });\n')
  const method = seg.indexOf('\n    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });\n')
  const attach = at('if (action && ATTACH_ACTIONS.has(action)) {')
  assert.ok(allowed >= 0 && method >= 0, 'jev_pair 段裡要有整行 `if (!pairAllowed(me)) return json(404…` 與整行 `if (req.method !== "POST") return json(405…`')
  assert.ok(auth < block, 'jev_pair 要在 asn_relay_auth 之後')
  assert.ok(allowed < method, 'pairAllowed（404）要在 method_not_allowed（405）之前')
  assert.ok(block < attach, 'jev_pair 要在附件動作之前')
  assert.equal(src.split('action === "jev_pair"').length - 1, 1, 'jev_pair 只有一個接線點')
})
