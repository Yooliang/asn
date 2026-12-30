import { closeAtEnd } from './_pglite_close.mjs'
import { P, PC, PC2, S, T1, U1, boot, one, read, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261230153000_mail_tip_quota.sql'
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const A = P(1), B = P(2)
const NOW = Date.parse('2026-12-30T06:00:00Z')
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
const MIN = 60_000, HOUR = 60 * MIN
const win = (name, left_pct, resetIn = 2 * HOUR, readAgo = MIN) => ({ name, left_pct, read_at: iso(NOW - readAgo), ...(resetIn === null ? {} : { resets_at: iso(NOW + resetIn) }), read_node: PC })
const CASES = [
  { name: '兩種額度都有，寫剩最少的那一個', windows: [win('five_hour', 38), win('weekly', 60, 72 * HOUR)], want: { window: 'five_hour', used_pct: 62, resets_at: iso(NOW + 2 * HOUR) } },
  { name: '一週的剩比較少', windows: [win('five_hour', 80), win('weekly', 9, 72 * HOUR)], want: { window: 'weekly', used_pct: 91, resets_at: iso(NOW + 72 * HOUR) } },
  { name: '剩一樣多，寫短的那一個', windows: [win('weekly', 50, 72 * HOUR), win('five_hour', 50)], want: { window: 'five_hour', used_pct: 50, resets_at: iso(NOW + 2 * HOUR) } },
  { name: '沒有重置時間就不寫', windows: [win('five_hour', 70, null)], want: { window: 'five_hour', used_pct: 30 } },
  { name: '沒有五小時和一週的，寫第一個', vendor: 'grok', windows: [win('monthly', 20, 72 * HOUR)], want: { window: 'monthly', used_pct: 80, resets_at: iso(NOW + 72 * HOUR) } },
  { name: '模型專用的額度不算', windows: [win('five_hour', 70), win('weekly_opus', 1, 72 * HOUR)], want: { window: 'five_hour', used_pct: 30, resets_at: iso(NOW + 2 * HOUR) } },
  { name: '已經過了重置時間的不算', windows: [win('five_hour', 1, -MIN), win('weekly', 40, 72 * HOUR)], want: { window: 'weekly', used_pct: 60, resets_at: iso(NOW + 72 * HOUR) } },
  { name: '五小時那筆太舊，不拿來寫', windows: [win('five_hour', 5, 2 * HOUR, 40 * MIN), win('weekly', 40, 72 * HOUR, 40 * MIN)], want: { window: 'weekly', used_pct: 60, resets_at: iso(NOW + 72 * HOUR) } },
  { name: '都沒有', windows: [], want: null },
  { name: '形狀不對', windows: { five_hour: 1 }, want: null },
]
const tight = (db, c) => one(db, 'relay.quota_tightest($1, $2, $3::jsonb, $4::timestamptz)', [c.vendor ?? 'claude', c.plan ?? '', JSON.stringify(c.windows), iso(NOW)])

test('#9005 剩最少的額度：寫哪一種、已用多少、何時重置', { skip }, async () => {
  const db = await boot(() => true)
  for (const c of CASES) assert.deepEqual(await tight(db, c), c.want, c.name)
})

test('#9005 原本的額度狀態一個字都不變：四個欄位，換法前後答案相同', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot(() => true)
  const ask = (db, c) => one(db, 'public.asn_relay_quota_state($1, $2, $3::jsonb, $4::timestamptz)', [c.vendor ?? 'claude', c.plan ?? '', JSON.stringify(c.windows), iso(NOW)])
  const more = [
    { name: '用完', windows: [win('five_hour', 0), win('weekly', 60, 72 * HOUR)] },
    { name: '用完但不知何時恢復', windows: [win('five_hour', 0, null)] },
    { name: '用完那筆太舊', windows: [win('weekly', 0, 72 * HOUR, 8 * HOUR)] },
    { name: 'Ultra 不看五小時', plan: 'Ultra', windows: [win('five_hour', 0), win('weekly', 60, 72 * HOUR)] },
    { name: '一週那筆比較新，五小時不算', windows: [win('five_hour', 0, 2 * HOUR, 90 * MIN), win('weekly', 60, 72 * HOUR)] },
    { name: 'Codex', vendor: 'codex', windows: [win('w300', 10), win('w10080', 90, 72 * HOUR), win('w99', 0)] },
  ]
  for (const c of [...CASES, ...more]) {
    const [x, y] = [await ask(before, c), await ask(after, c)]
    assert.deepEqual(y, x, c.name)
    assert.deepEqual(Object.keys(y).sort(), ['read_at', 'resets_at', 'state', 'window'], c.name)
  }
})

async function world() {
  const db = await boot(() => true)
  await db.exec(`
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values ('${A}', '${T1}', '${PC}', '小甲', '${S(1)}', 'claude'), ('${B}', '${T1}', '${PC2}', '小乙', '${S(2)}', 'codex');
    insert into relay.asn_accounts(node, accounts) values ('${PC}', '[{"vendor":"claude","email":"a@x.tw","current":true}]'), ('${PC2}', '[{"vendor":"codex","email":"b@x.tw","current":true}]');`)
  return db
}
const live = (name, left_pct) => ({ name, left_pct, read_at: iso(Date.now()), resets_at: iso(Date.now() + 2 * HOUR) })
const put = (db, vendor, account, windows) => db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, $2, $3, $4::jsonb)
  on conflict (user_id, vendor, account) do update set windows = excluded.windows`, [U1, vendor, account, JSON.stringify(windows)])
async function quotas(db) {
  const { rows: [{ id }] } = await db.query(`insert into relay.messages(tenant_id, from_node, from_agent, to_node, to_agent, body) values ('${T1}', '${PC}', '小甲', '${PC2}', '小乙', '早安') returning id`)
  const { status } = (await one(db, 'public.asn_relay_mail_tips($1, $2::uuid[])', [PC2, [id]]))[id]
  return Object.fromEntries(status.map(s => [s.who, s.quota]))
}

test('#9005 跟著信給的額度多帶已用百分比；用完、查不到時照舊，不多帶', { skip }, async () => {
  const db = await world()
  await put(db, 'claude', 'a@x.tw', [live('five_hour', 4), live('weekly', 50)])
  await put(db, 'codex', 'b@x.tw', [live('w300', 38), live('w10080', 70)])
  let q = await quotas(db)
  assert.deepEqual([q.from.state, q.from.tight.window, q.from.tight.used_pct], ['ok', 'five_hour', 96])
  assert.deepEqual([q.self.state, q.self.tight.window, q.self.tight.used_pct], ['ok', 'w300', 62])
  assert.match(q.self.tight.resets_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  await put(db, 'claude', 'a@x.tw', [live('five_hour', 0)])
  await put(db, 'codex', 'b@x.tw', [])
  q = await quotas(db)
  assert.deepEqual([q.from.state, 'tight' in q.from, q.self.state, 'tight' in q.self], ['exhausted', false, 'unknown', false])
  assert.deepEqual(Object.keys(await one(db, 'public.asn_relay_partner_quota($1)', [B])).sort(), ['read_at', 'resets_at', 'state', 'window'], '寄信前檢查用的那支不多帶欄位')
})

test('#9005 後台用自己的身分直接問額度狀態，照樣問得到，答案跟換法前一樣', { skip }, async () => {
  const [before, after] = [await boot(f => f < F), await boot(() => true)]
  const ask = async (db, c) => {
    await db.exec('set role service_role')
    try { return await one(db, 'public.asn_relay_quota_state($1, $2, $3::jsonb, $4::timestamptz)', [c.vendor ?? 'claude', c.plan ?? '', JSON.stringify(c.windows), iso(NOW)]) } finally { await db.exec('reset role') }
  }
  for (const c of CASES) assert.deepEqual(await ask(after, c), await ask(before, c), c.name)
})

test('#9005 只有後台自己能呼叫；退回檔把兩支函式換回原樣、新的拿掉、可重跑', { skip }, async () => {
  const db = await boot(() => true)
  const sigs = ['relay.quota_windows(text, text, jsonb, timestamptz)', 'relay.quota_tightest(text, text, jsonb, timestamptz)', 'relay.partner_quota_tight(text)', 'relay.mail_tip_person(text, jsonb)', 'public.asn_relay_quota_state(text, text, jsonb, timestamptz)']
  for (const sig of sigs) for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_function_privilege('${role}', '${sig}', 'execute')`), false, `${role} ${sig}`)
  assert.equal(await one(db, `has_function_privilege('service_role', '${sigs[4]}', 'execute')`), true)
  const src = async (d, sig) => one(d, `(select prosrc from pg_proc where oid = to_regprocedure('${sig}'))`)
  const old = await boot(f => f < F)
  for (let i = 0; i < 2; i += 1) {
    await db.exec(down)
    for (const sig of sigs.slice(0, 3)) assert.equal(await one(db, `to_regprocedure('${sig}') is null`), true, sig)
    for (const sig of sigs.slice(3)) assert.equal(await src(db, sig), await src(old, sig), sig)
  }
  await db.exec(read(F))
  assert.equal(await one(db, `to_regprocedure('${sigs[2]}') is not null`), true)
})

test('#9005 換過再套一次不變；要換的那一處不是剛好一處就整支停下，套用和退回都一樣', { skip }, async () => {
  const db = await boot(() => true)
  const src = () => one(db, "(select pg_get_functiondef('relay.mail_tip_person(text, jsonb)'::regprocedure))")
  const now = await src()
  await db.exec(read(F))
  assert.equal(await src(), now)
  const calls = { [read(F)]: 'public.asn_relay_partner_quota(p_partner)', [down]: 'relay.partner_quota_tight(p_partner)' }
  for (const [sql, call] of Object.entries(calls)) {
    for (const body of ['null::jsonb', `coalesce(${call}, ${call})`]) {
      await db.exec(`create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}'::jsonb) returns jsonb language sql as $f$ select ${body} $f$`)
      const kept = await src()
      await assert.rejects(db.exec(sql), /找不到唯一一處額度/)
      await db.exec('rollback')
      assert.equal(await src(), kept)
    }
  }
})
