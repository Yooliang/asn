import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { skip, world, phone, post, U1, U2 } from './_retry_world.mjs'

closeAtEnd()
const MIG = '20261229912000_line_push_quota.sql'
const mig = readMigration(MIG), down = readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`)
const LINE = 'U' + '2'.repeat(32)
const FULL = () => new Response(JSON.stringify({ message: 'You have reached your monthly limit.' }), { status: 429 })
const OK = () => new Response('{}', { status: 200 })

async function boot({ realMonth = false } = {}) {
  const w = await world()
  if (!realMonth) await w.db.exec(`create or replace function relay.line_push_month_start() returns timestamptz language sql stable set search_path to '' as $f$ select now() - interval '30 days' $f$`)
  await w.db.query(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, $3)`, [LINE, U2, `${LINE}@line.invalid`])
  let reply = OK
  w.backend.outside = url => (String(url).includes('api.line.me') ? reply() : undefined)
  const say = async (body, answer = OK) => {
    reply = answer
    const r = await w.call('room_post', post(phone, { room: w.room, body }))
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.sent.filter(x => x.to.includes('api.line.me')).length
  }
  const q = async sql => (await w.db.query(sql)).rows
  const told = async () => (await q(`select count(distinct coalesce(fanout_id, id))::int n from relay.messages where kind = 'notice:line_push_quota'`))[0].n
  const results = async () => (await q(`select result, error from relay.line_push_log order by id`)).map(r => `${r.result}:${r.error ?? ''}`)
  const back = (minutes, where = 'true') => w.db.exec(`update relay.line_push_log set at = at - interval '${minutes} minutes' where ${where}`)
  const read = () => w.db.exec(`update relay.room_members set read_seq = (select max(seq) from relay.room_messages where room_id = '${w.room}') where room_id = '${w.room}' and member = '~u:${U2}'`)
  return { ...w, say, q, told, results, back, read }
}

test('#4408 靜態：不加資料表，只多兩支函式和兩支內部小函式、一個索引；只授權 service_role；回復檔整個拿掉', () => {
  assert.doesNotMatch(mig, /create table/)
  assert.deepEqual([...mig.matchAll(/create or replace function (\S+?)\(/g)].map(m => m[1]), ['relay.line_push_month_start', 'relay.line_push_limited', 'public.asn_relay_line_push_gate', 'public.asn_relay_line_push_quota'])
  for (const sig of ['relay.line_push_month_start()', 'relay.line_push_limited()']) assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
  for (const sig of ['public.asn_relay_line_push_gate()', 'public.asn_relay_line_push_quota(text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  assert.doesNotMatch(mig + down, /--/)
  for (const d of ['function if exists public.asn_relay_line_push_quota(text)', 'function if exists public.asn_relay_line_push_gate()', 'function if exists relay.line_push_limited()', 'function if exists relay.line_push_month_start()', 'index if exists relay.line_push_log_quota_at_idx']) assert.ok(down.includes(`drop ${d};`), d)
  assert.match(down, /delete from relay\.notice_priority where topic = 'line_push_quota';/)
})

test('#4408 額度用完：主持人收到一則通知；同一個小時內不再真的打 LINE；停推的那幾則不會把下一次試打往後推', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  assert.equal(await w.told(), 1)
  const notes = await w.q(`select m.body, n.owner_user from relay.messages m join relay.nodes n on n.id = m.to_node where m.kind = 'notice:line_push_quota'`)
  assert.ok(notes.length > 0)
  for (const n of notes) {
    assert.match(n.body, /這個月的 LINE 提醒用完了/)
    assert.equal(n.owner_user, U1)
  }
  assert.equal(await w.say('二'), 0)
  assert.equal(await w.say('三'), 0)
  assert.deepEqual(await w.results(), ['quota:monthly_limit', 'quota:paused', 'quota:paused'])
  assert.equal(await w.told(), 1)
  await w.back(59, `error = 'monthly_limit'`)
  assert.equal(await w.say('三之一'), 0, '還不滿一小時，照樣停推')
  await w.back(2, `error = 'monthly_limit'`)
  assert.equal(await w.say('四'), 1, '滿一小時就試，不管中間停推了幾則')
})

test('#4408 過了一小時再試一次：又撞到就再等一小時，打得出去就恢復照推', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.back(61)
  assert.equal(await w.say('二', FULL), 1)
  assert.equal(await w.say('三'), 0)
  await w.back(61)
  assert.equal(await w.say('四'), 1)
  await w.read()
  assert.equal(await w.say('五'), 1)
  assert.deepEqual(await w.results(), ['quota:monthly_limit', 'quota:monthly_limit', 'quota:paused', 'sent:', 'sent:'])
})

test('#4408 試打沒撞到額度也沒送成：算試過了，一小時內不再試，也不當成恢復', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.back(61)
  assert.equal(await w.say('二', () => new Response('{}', { status: 500 })), 1)
  assert.equal(await w.say('三'), 0)
  assert.deepEqual(await w.results(), ['quota:monthly_limit', 'failed:http_500', 'quota:paused'])
})

test('#4408 同一位主持人同一個月只收一則；跨到下個月：上個月的用完不算數，再用完才再收', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.back(61)
  assert.equal(await w.say('二'), 1)
  await w.read()
  assert.equal(await w.say('三', FULL), 1)
  assert.equal(await w.told(), 1)
  await w.back(60 * 24 * 40)
  await w.db.exec(`update relay.messages set created_at = created_at - interval '40 days' where kind = 'notice:line_push_quota'`)
  assert.equal(await w.say('四', () => new Response('{}', { status: 500 })), 1, '上個月撞到的，這個月第一則照打')
  await w.read()
  assert.equal(await w.say('五'), 1, '這個月沒撞到過，剛才送不成也不算停推')
  assert.equal(await w.told(), 1, '沒撞到就不寄')
  await w.read()
  assert.equal(await w.say('六', FULL), 1)
  assert.equal(await w.told(), 2)
})

test('#4408 主持人把這一種通知關掉：照樣停推，不寄；之後打開，這個月下一則停推的發言才寄', { skip }, async () => {
  const w = await boot()
  const adjust = v => w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"notice_adjust":{"line_push_quota":${v}}}' where owner_user = '${U1}'`)
  await adjust(-99)
  assert.equal(await w.say('一', FULL), 1)
  assert.equal(await w.told(), 0)
  assert.equal(await w.say('二'), 0)
  assert.equal(await w.told(), 0)
  await adjust(0)
  assert.equal(await w.say('三'), 0)
  assert.equal(await w.told(), 1, '沒寄出去的不算寄過')
  assert.equal(await w.say('四'), 0)
  assert.equal(await w.told(), 1)
})

test('#4408 重跑一樣；回復後照舊每則都打 LINE（舊的行為）', { skip }, async () => {
  const w = await boot()
  await w.db.exec(runnable(mig))
  assert.equal(await w.say('一', FULL), 1)
  await w.db.exec(runnable(down))
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname in ('asn_relay_line_push_gate', 'asn_relay_line_push_quota', 'line_push_limited', 'line_push_month_start')`))[0].n, 0)
  assert.equal(await w.say('二', FULL), 1)
  assert.equal(await w.say('三', FULL), 1)
})

test('#4408 每月從台北時間月初算：台北的月初之後撞到的算這個月，之前撞到的不算', { skip }, async () => {
  const w = await boot({ realMonth: true })
  assert.equal(await w.say('一', FULL), 1)
  const taipei = new Date(Date.now() + 8 * 3600e3)
  const start = Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth(), 1) - 8 * 3600e3
  const limited = async ms => {
    await w.db.query(`update relay.line_push_log set at = $1 where result = 'quota'`, [new Date(ms).toISOString()])
    return (await w.q(`select public.asn_relay_line_push_gate() g`))[0].g.limited
  }
  assert.equal(await limited(start + 60e3), true, '台北月初過一分鐘撞到的，算這個月')
  assert.equal(await limited(start - 60e3), false, '台北月初前一分鐘撞到的，是上個月')
})

test('#4408 這個月沒用完：就算被呼叫也不寄主持人通知', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一'), 1)
  const r = (await w.q(`select public.asn_relay_line_push_quota('${w.room}') r`))[0].r
  assert.equal(r.notify, 'skipped')
  assert.equal(await w.told(), 0)
})
