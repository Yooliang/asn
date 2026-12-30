import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()

const F = '20261227170000_inbox_watch_wait_text.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const MAIL = "body like '%收信%' and kind like 'notice:%'"

let db
const q = async (sql, args) => (await db.query(sql, args)).rows
const watch = async () => (await q('select public.asn_relay_inbox_watch(true) r'))[0].r.sent
const notices = async () => (await q(`select body from relay.messages where ${MAIL} order by created_at`)).map(r => r.body)
const later = async minutes => {
  const back = `- interval '${minutes} minutes'`
  await db.exec(`update relay.inbox_watch set stuck_since = stuck_since ${back}, alert_since = alert_since ${back}, episode_oldest_at = episode_oldest_at ${back}, notified_at = notified_at ${back}, updated_at = now();
    update relay.messages set created_at = created_at ${back}, acked_at = acked_at ${back};
    update relay.nodes set last_seen_at = now()`)
}

before(async () => {
  if (skip) return
  db = keepUntilEnd(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', now());
    insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at, acked_at)
      select 'pc1', 'x', 'pc1', a, '以前收得到', '${T1}', now() - interval '3 hours', now() - interval '3 hours' from unnest(array['甲', '乙']) a;
    insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at)
      select 'pc1', 'x', 'pc1', a, '卡住的信', '${T1}', now() - age from (values ('甲', interval '16 minutes'), ('乙', interval '15 minutes 30 seconds')) v(a, age)`)
})

test('兩小時內寫分鐘、兩天內寫小時、再久寫天', { skip }, async () => {
  const rows = await q('select m, relay.wait_text(m) t from unnest(array[0, 119, 120, 1441, 2879, 2880, 10080]) m')
  assert.deepEqual(rows.map(r => r.t), ['0 分鐘', '119 分鐘', '2 小時', '24 小時', '48 小時', '2 天', '7 天'])
})

test('從卡住到恢復走一遍：第一則寫分鐘；隔一天的提醒與恢復寫小時，不寫一千多分鐘', { skip }, async () => {
  assert.equal(await watch(), 0)
  await later(11)
  assert.equal(await watch(), 1)
  await later(5)
  assert.equal(await watch(), 0, '卡著的時候不重複寄')
  await later(24 * 60)
  assert.equal(await watch(), 1)
  await db.exec("update relay.messages set acked_at = now() where body = '卡住的信'")
  assert.equal(await watch(), 1)
  assert.deepEqual((await notices()).map(b => b.split('\n').slice(0, 2)), [
    ['工作機：收信可能卡住了', '還在線，但寄給 甲、乙 的 2 封信都沒有送到，最舊的已經等了 27 分鐘。可能要重開 ASN。'],
    ['工作機：收信還是卡著', '寄給 甲、乙 的 2 封信沒有送到，最舊的已經等了 25 小時。'],
    ['工作機：收信恢復了', '卡了約 25 小時，現在都送到了。'],
  ])
})

test('第一則就已經等很久（例如電腦關了一晚）：也寫小時', { skip }, async () => {
  await db.exec(`delete from relay.messages where ${MAIL};
    insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at)
      select 'pc1', 'x', 'pc1', a, '關機時的信', '${T1}', now() - interval '10 hours' from unnest(array['甲', '乙']) a`)
  await watch()
  await later(11)
  assert.equal(await watch(), 1)
  assert.match((await notices()).at(-1), /最舊的已經等了 10 小時。可能要重開 ASN。/)
})

test('回復檔：函式換回上一版的寫法，幫手拿掉；再套一次又回到新的', { skip }, async () => {
  const src = async () => (await q("select prosrc s from pg_proc where proname = 'asn_relay_inbox_watch'"))[0].s
  const now = await src()
  await db.exec(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`))
  assert.match(await src(), /v_mins \|\| ' 分鐘。/)
  assert.equal((await q("select to_regprocedure('relay.wait_text(integer)') is null gone"))[0].gone, true)
  await db.exec(readMigration(F))
  await db.exec(readMigration('20261227501600_pair_steps.sql'))
  assert.equal(await src(), now)
})
