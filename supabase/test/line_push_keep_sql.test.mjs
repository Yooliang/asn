import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224171500_line_push_keep.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()

test('#4408 第二片靜態：三支函式只給 service_role；每天清一次紀錄；回復檔撤排程、拿掉清理函式與欄位；沒有註釋', () => {
  for (const fn of ['asn_relay_line_push_claim(text, bigint, integer)', 'asn_relay_line_push_result(bigint, text, text)', 'asn_relay_line_push_prune()']) {
    assert.ok(mig.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn)
    assert.ok(mig.includes(`grant execute on function public.${fn} to service_role;`), fn)
  }
  assert.ok(down.includes('drop function if exists public.asn_relay_line_push_prune();'))
  assert.ok(down.includes("select cron.unschedule('asn-line-push-log-prune')"))
  assert.ok(down.includes('alter table relay.line_push_log drop column if exists prev_seq;'))
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(files.at(-1) >= F)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

test('#4408 第二片靜態：每日上限先以收件人加鎖再計數，同一人同時兩則不會都推', () => {
  const lock = mig.indexOf("perform pg_advisory_xact_lock(hashtextextended('asn_line_push:' || r.user_id::text, 0));")
  const count = mig.indexOf('from relay.line_push_log l')
  assert.ok(lock > 0, '每日上限要以收件人加鎖')
  assert.ok(count > lock, '鎖要在計數之前')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222', U3 = '33333333-3333-4333-8333-333333333333'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002', T3 = 'aaaaaaaa-0000-4000-8000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'oth5d6'
const L1 = 'U' + '1'.repeat(32), L2 = 'U' + '2'.repeat(32), L3 = 'U' + '3'.repeat(32)
const hash = s => createHash('sha256').update(s).digest('hex')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql = mig) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(runnable(sql))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華'), ('${T3}', '${U3}', '阿強');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', 'LINE 一', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', 'LINE 二', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());
    insert into relay.line_identities(line_user_id, user_id, auth_email) values ('${L2}', '${U2}', 'line-2@x.y'), ('${L3}', '${U3}', 'line-3@x.y');`)
  const rpc = async (fn, args = {}) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  for (const [u, n, code] of [[U2, Q2, 'one'], [U3, Q3, 'two']]) {
    await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(code),
      p_invitee: null, p_perm: 'view', p_ai_note: null, p_consent_version: null,
    })
    assert.ok((await rpc('asn_relay_group_invite_accept', { p_user: u, p_node: n, p_code_hash: hash(code) })).room_id)
  }
  const ai = async body => Number((await rpc('asn_relay_room_post', { p_node: W1, p_agent: 'p01', p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: null })).seq)
  const say = async (u, n, body) => Number((await rpc('asn_relay_room_post', { p_node: n, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: u })).seq)
  const read = (u, n) => rpc('asn_relay_group_read', { p_node: n, p_agent: null, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: true, p_mark: true, p_signed_user: u })
  const claim = async (seq, max = 5) => rpc('asn_relay_line_push_claim', { p_room: g.id, p_seq: seq, p_day_max: max })
  const to = async (seq, max) => ((await claim(seq, max)).targets ?? []).map(t => t.to).sort()
  const ids = async (seq, max) => Object.fromEntries(((await claim(seq, max)).targets ?? []).map(t => [t.to, t.id]))
  const result = (id, r, e = null) => rpc('asn_relay_line_push_result', { p_id: id, p_result: r, p_error: e })
  const pushed = async u => (await db.query('select pushed_seq from relay.line_push_state where room_id = $1 and user_id = $2', [g.id, u])).rows[0]?.pushed_seq ?? null
  return { db, g, rpc, ai, say, read, claim, to, ids, result, pushed }
}

test('#4408 實跑：推播失敗或額度用完時推送進度退回，下一則還能推；送出的照舊等讀過', { skip }, async () => {
  const w = await world()
  const s1 = await w.ai('第一則')
  const a = await w.ids(s1)
  assert.deepEqual(await w.result(a[L2], 'failed', 'http_400'), { ok: true })
  assert.deepEqual(await w.result(a[L3], 'quota', 'monthly_limit'), { ok: true })
  assert.equal(await w.pushed(U2), null)
  assert.equal(await w.pushed(U3), null)
  const s2 = await w.ai('第二則')
  const b = await w.ids(s2)
  assert.deepEqual(Object.keys(b).sort(), [L2, L3], '失敗與額度用完的人，下一則照推')
  await w.result(b[L2], 'sent')
  await w.result(b[L3], 'sent')
  assert.deepEqual(await w.to(await w.ai('第三則')), [], '送出過、還沒讀的不再推')
})

test('#4408 實跑：失敗時退回上一次送出的那一則；更新的推送已經寫進去時不被舊結果蓋掉', { skip }, async () => {
  const w = await world()
  const s1 = await w.ai('第一則')
  await w.result((await w.ids(s1))[L2], 'sent')
  await w.read(U2, Q2)
  const s2 = await w.ai('第二則')
  await w.result((await w.ids(s2))[L2], 'failed', 'network')
  assert.equal(Number(await w.pushed(U2)), s1)
  const s3 = await w.ai('第三則')
  const late = (await w.ids(s3))[L2]
  assert.ok(late, '退回之後第三則照推')
  await w.read(U2, Q2)
  const s4 = await w.ai('第四則')
  assert.ok((await w.ids(s4))[L2])
  assert.deepEqual(await w.result(late, 'failed', 'network'), { ok: true })
  assert.equal(Number(await w.pushed(U2)), s4, '第三則的失敗晚到，不退回第四則')
})

test('#4408 實跑：每日上限算送出中、送出、失敗的，不算額度用完沒打出去的', { skip }, async () => {
  const w = await world()
  const a = await w.ids(await w.ai('第一則'), 1)
  await w.result(a[L3], 'quota', 'monthly_limit')
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.ai('第二則'), 1), [L3], '送出中的那位到上限；額度用完的那位不算')
  await w.db.query("update relay.line_push_log set result = 'failed', error = 'http_403' where result = 'pending'")
  await w.db.query('delete from relay.line_push_state')
  assert.deepEqual(await w.to(await w.ai('第三則'), 1), [], '失敗的也算，被封鎖的人一天最多打上限那麼多次')
})

test('#4408 實跑：每日上限是滾動 24 小時', { skip }, async () => {
  const w = await world()
  const a = await w.ids(await w.ai('第一則'), 1)
  await w.result(a[L2], 'sent')
  await w.result(a[L3], 'sent')
  await w.db.query("update relay.line_push_log set at = now() - interval '23 hours' where id = $1", [a[L2]])
  await w.db.query("update relay.line_push_log set at = now() - interval '25 hours' where id = $1", [a[L3]])
  await w.read(U2, Q2)
  await w.read(U3, Q3)
  assert.deepEqual(await w.to(await w.ai('第二則'), 1), [L3])
})

test('#4408 實跑：已經讀到這一則的人不推；舊序號晚到或讀過後重問都不推', { skip }, async () => {
  const w = await world()
  const s1 = await w.ai('第一則')
  await w.read(U2, Q2)
  assert.deepEqual(await w.to(s1), [L3], '收件人已讀到這一則')
  const s2 = await w.ai('第二則')
  assert.deepEqual(await w.to(s2), [L2])
  await w.read(U2, Q2)
  assert.deepEqual(await w.to(s2), [], '讀過之後重問同一則')
  assert.deepEqual(await w.to(s1), [], '舊序號晚到')
})

test('#4408 實跑：同一人有多筆成員列時取最大的已讀位置', { skip }, async () => {
  const w = await world()
  await w.db.query("insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, 'line-1@x.y')", [L1, U1])
  await w.db.query("insert into relay.room_members(room_id, member) values ($1, '~owner')", [w.g.id])
  const s1 = await w.ai('第一則')
  await w.result((await w.ids(s1))[L1], 'sent')
  await w.read(U1, PHN)
  assert.deepEqual(await w.to(await w.ai('第二則')), [L1], '~u: 那列讀過，~owner 那列沒讀')
})

test('#4408 實跑：經過移出動作移出的人不再收到；離開也是系統訊息，照推給其他人', { skip }, async () => {
  const w = await world()
  const ref = (await w.db.query('select member_ref from relay.room_members where room_id = $1 and member = $2', [w.g.id, `~u:${U3}`])).rows[0].member_ref
  assert.equal((await w.rpc('asn_relay_group_member_remove', { p_user: U1, p_node: PHN, p_room: w.g.id, p_ref: ref })).ok, true)
  assert.deepEqual(await w.to(null), [L2], '移出的系統訊息推給其他人，不推給被移出的人')
  await w.read(U2, Q2)
  assert.deepEqual(await w.to(await w.ai('移出之後')), [L2])
  const v = await world()
  assert.deepEqual(await v.rpc('asn_relay_group_leave', { p_user: U3, p_node: Q3, p_room: v.g.id }), { ok: true })
  assert.deepEqual(await v.to(null), [L2])
})

test('#4408 實跑：不給序號就推群組最新一則（系統訊息的入口用）；開頭紀錄不算、發話者本人不推', { skip }, async () => {
  const w = await world()
  await w.say(U2, Q2, '我先說')
  assert.deepEqual(await w.to(null), [L3])
  await w.read(U3, Q3)
  await w.ai('還沒推的這則')
  const s = await w.ai('之後變開頭紀錄')
  await w.db.query('update relay.room_messages set is_seed = true where room_id = $1 and seq = $2', [w.g.id, s])
  assert.ok((await w.to(null)).includes(L3), '最新一則是開頭紀錄時，推它前面那一則')
  assert.deepEqual(await w.rpc('asn_relay_line_push_claim', { p_room: 'r-empty', p_seq: null, p_day_max: 5 }), { targets: [] })
  assert.deepEqual(await w.rpc('asn_relay_line_push_claim', { p_room: w.g.id, p_seq: 0, p_day_max: 5 }), { error: 'bad_request' })
})

test('#4408 實跑：系統訊息做動作的人還沒讀到那一則，也不推給本人', { skip }, async () => {
  const w = await world()
  const s = await w.say(U2, Q2, '阿華做了一個動作')
  await w.db.query("update relay.room_members set read_seq = 0 where room_id = $1 and member = $2", [w.g.id, `~u:${U2}`])
  assert.deepEqual(await w.to(s), [L3])
  assert.deepEqual(await w.to(null), [])
})

test('#4408 實跑：已封存的群組不推', { skip }, async () => {
  const w = await world()
  const s = await w.ai('封存前最後一則')
  await w.db.query('update relay.rooms set archived_at = now() where id = $1', [w.g.id])
  assert.deepEqual(await w.claim(s), { targets: [] })
  assert.deepEqual(await w.claim(null), { targets: [] })
})

test('#4408 實跑：清理只刪 35 天前的紀錄，排程每天跑', { skip }, async () => {
  const w = await world()
  const a = await w.ids(await w.ai('第一則'))
  await w.db.query("update relay.line_push_log set at = now() - interval '36 days' where id = $1", [a[L2]])
  await w.db.query("update relay.line_push_log set at = now() - interval '34 days' where id = $1", [a[L3]])
  assert.deepEqual(await w.rpc('asn_relay_line_push_prune'), { ok: true, removed: 1 })
  assert.deepEqual((await w.db.query('select id from relay.line_push_log')).rows.map(r => Number(r.id)), [a[L3]])
  const job = (await w.db.query("select schedule, command from cron.job where jobname = 'asn-line-push-log-prune'")).rows
  assert.equal(job.length, 1)
  assert.match(job[0].command, /asn_relay_line_push_prune\(\)/)
})

test('#4408 第二片還原驗證：套回復檔後失敗不退回、清理函式與排程都不在、欄位拿掉', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  const a = await w.ids(await w.ai('第一則'))
  await w.result(a[L2], 'failed', 'http_400')
  assert.deepEqual(await w.to(await w.ai('第二則')), [], '回到第一片：失敗也記成推過')
  await assert.rejects(w.rpc('asn_relay_line_push_prune'), /asn_relay_line_push_prune/)
  assert.equal((await w.db.query("select count(*)::int n from cron.job where jobname = 'asn-line-push-log-prune'")).rows[0].n, 0)
  assert.equal((await w.db.query("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'line_push_log' and column_name = 'prev_seq'")).rows[0].n, 0)
})
