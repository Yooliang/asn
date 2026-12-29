import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { skip, world, phone, post, U1, U2 } from './_retry_world.mjs'

closeAtEnd()
const MIG = '20261229130000_line_push_quota.sql'
const mig = readMigration(MIG), down = readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`)
const LINE = 'U' + '2'.repeat(32)
const FULL = () => new Response(JSON.stringify({ message: 'You have reached your monthly limit.' }), { status: 429 })
const OK = () => new Response('{}', { status: 200 })

async function boot() {
  const w = await world()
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
  const results = async () => (await q(`select result from relay.line_push_log order by id`)).map(r => r.result)
  const state = async () => (await q(`select hit_at is not null hit, tried_at is not null tried from relay.line_push_quota`))[0] ?? null
  const read = () => w.db.exec(`update relay.room_members set read_seq = (select max(seq) from relay.room_messages where room_id = '${w.room}') where room_id = '${w.room}' and member = '~u:${U2}'`)
  return { ...w, say, q, told, results, state, read }
}

test('#4408 靜態：只多兩支函式與兩張表、只授權 service_role；回復檔整個拿掉', () => {
  assert.deepEqual([...mig.matchAll(/create or replace function (\S+?)\(/g)].map(m => m[1]), ['relay.line_push_month', 'public.asn_relay_line_push_gate', 'public.asn_relay_line_push_quota'])
  assert.ok(mig.includes('revoke all on function relay.line_push_month(timestamptz) from public, anon, authenticated;'))
  for (const sig of ['public.asn_relay_line_push_gate()', 'public.asn_relay_line_push_quota(text, text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  assert.doesNotMatch(mig + down, /--/)
  assert.match(down, /drop function if exists public\.asn_relay_line_push_quota\(text, text\);/)
  assert.match(down, /drop function if exists public\.asn_relay_line_push_gate\(\);/)
  assert.match(down, /delete from relay\.notice_priority where topic = 'line_push_quota';/)
})

test('#4408 額度用完：記下來、主持人收到一則通知；同一個小時內不再真的打 LINE', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  assert.deepEqual(await w.state(), { hit: true, tried: true })
  assert.equal(await w.told(), 1)
  const notes = await w.q(`select m.body, n.owner_user from relay.messages m join relay.nodes n on n.id = m.to_node where m.kind = 'notice:line_push_quota'`)
  assert.ok(notes.length > 0)
  for (const n of notes) {
    assert.match(n.body, /這個月的 LINE 提醒用完了/)
    assert.equal(n.owner_user, U1)
  }
  const tried = async () => (await w.q(`select tried_at::text t from relay.line_push_quota`))[0].t
  const first = await tried()
  assert.equal(await w.say('二'), 0)
  assert.equal(await w.say('三'), 0)
  assert.equal(await tried(), first, '停推期間的發言不能把下一次試打一直往後推')
  assert.deepEqual(await w.results(), ['quota', 'quota', 'quota'])
  assert.equal(await w.told(), 1)
})

test('#4408 過了一小時再試一次：打得出去就恢復照推，沒打出去就再等一小時', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.db.exec(`update relay.line_push_quota set tried_at = now() - interval '61 minutes'`)
  assert.equal(await w.say('二', FULL), 1)
  assert.equal(await w.say('三'), 0)
  await w.db.exec(`update relay.line_push_quota set tried_at = now() - interval '61 minutes'`)
  assert.equal(await w.say('四'), 1)
  assert.deepEqual(await w.state(), { hit: false, tried: false })
  await w.read()
  assert.equal(await w.say('五'), 1)
  assert.deepEqual(await w.results(), ['quota', 'quota', 'quota', 'sent', 'sent'])
})

test('#4408 同一位主持人同一個月只收一則；下個月再用完才再收', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.db.exec(`update relay.line_push_quota set tried_at = now() - interval '61 minutes'`)
  assert.equal(await w.say('二'), 1)
  await w.read()
  assert.equal(await w.say('三', FULL), 1)
  assert.equal(await w.told(), 1)
  await w.db.exec(`update relay.line_push_quota_told set month = (month - interval '1 month')::date`)
  await w.db.exec(`update relay.line_push_quota set tried_at = now() - interval '61 minutes'`)
  assert.equal(await w.say('四', FULL), 1)
  assert.equal(await w.told(), 2)
})

test('#4408 主持人把這一種通知關掉：照樣停推，不寄通知', { skip }, async () => {
  const w = await boot()
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"notice_adjust":{"line_push_quota":-99}}' where owner_user = '${U1}'`)
  assert.equal(await w.say('一', FULL), 1)
  assert.equal(await w.told(), 0)
  assert.equal(await w.say('二'), 0)
})

test('#4408 重跑一樣；回復後照舊每則都打 LINE（舊的行為）', { skip }, async () => {
  const w = await boot()
  await w.db.exec(runnable(mig))
  assert.equal(await w.say('一', FULL), 1)
  await w.db.exec(runnable(down))
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname in ('asn_relay_line_push_gate', 'asn_relay_line_push_quota')`))[0].n, 0)
  assert.equal(await w.say('二', FULL), 1)
  assert.equal(await w.say('三', FULL), 1)
})

test('#4408 跨月：上個月記的用完不算數，新月份第一則照打，不寄「這個月用完了」', { skip }, async () => {
  const w = await boot()
  assert.equal(await w.say('一', FULL), 1)
  await w.db.exec(`update relay.line_push_quota set hit_at = now() - interval '40 days', tried_at = now() - interval '10 minutes'; delete from relay.line_push_quota_told`)
  const before = await w.told()
  assert.equal(await w.say('二'), 1)
  assert.equal(await w.told(), before)
  assert.deepEqual(await w.state(), { hit: false, tried: false })
  assert.equal((await w.q(`select count(*)::int n from relay.line_push_quota_told`))[0].n, 0)
})

test('#4408 通知沒寄成（發件太頻繁）：不算寄過，下一次再用完會再寄', { skip }, async () => {
  const w = await boot()
  const [{ id: node, tenant_id: tenant }] = await w.q(`select n.id, n.tenant_id from relay.nodes n where n.owner_user = '${U1}' and n.status = 'active' order by n.kind is not distinct from 'web', n.last_seen_at desc nulls last, n.id limit 1`)
  for (let i = 0; i < 3; i++) await w.db.query(`insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, to_agent, body, kind) values (gen_random_uuid(), $1, $2, 'ASN 通知', $2, 'ASN', '舊的', 'notice:line_push_quota')`, [tenant, node])
  const crowded = await w.told()
  assert.equal(await w.say('一', FULL), 1)
  assert.equal(await w.told(), crowded)
  assert.equal((await w.q(`select count(*)::int n from relay.line_push_quota_told`))[0].n, 0)
  await w.db.exec(`delete from relay.messages where body = '舊的'`)
  assert.equal(await w.say('二'), 0)
  assert.equal(await w.told(), 1)
})
