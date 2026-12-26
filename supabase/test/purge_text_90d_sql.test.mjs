import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()

const F = '20261224486700_purge_text_90d.sql'
const JOBS = ['relay-purge-text-90d']
const GONE = '（超過 90 天，內容已刪除）'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const P1 = 'p_00000000000000000001'

const SEED = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
  insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
    ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
  insert into relay.rooms(id, name, created_by, tenant_id) values ('r1', '群組', 'pc1', '${T1}');
  insert into relay.launches(requested_by, node, profile, name, cwd, first_message, tenant_id, created_at)
    select 'pc1', 'pc1', 'p', v.tag, '/x', '第一句話', '${T1}', now() - v.age from (values ('滿期', interval '91 days'), ('留著', interval '89 days')) v(tag, age);
  insert into relay.partner_ops(tenant_id, requested_by, node, name, op, note, created_at)
    select '${T1}', 'pc1', 'pc1', v.tag, 'restart', '交接說明', now() - v.age from (values ('滿期', interval '91 days'), ('留著', interval '89 days')) v(tag, age);
  insert into relay.room_confirms(room_id, requester, host_user, kind, summary, created_at)
    select 'r1', 'pc1~a', '${U1}', 'deploy', v.tag, now() - v.age from (values ('滿期', interval '91 days'), ('留著', interval '89 days')) v(tag, age);
  insert into relay.room_card_requests(room_id, requester, ai_node, ai_partner, user_id, member, seq, summary, created_at)
    select 'r1', 'pc1~a', 'pc1', '${P1}', '${U2}', '~u:${U2}', v.seq, v.tag, now() - v.age from (values (1, '滿期', interval '91 days'), (2, '留著', interval '89 days')) v(seq, tag, age);
  insert into relay.person_invites(code_hash, kind, room_id, created_by_user, ai_note, expires_at, used_at, used_by_user)
    select v.code, 'room', 'r1', '${U1}', v.tag, now() - v.age, v.used, case when v.used is not null then '${U2}'::uuid end from (values
      (repeat('1', 64), '滿期', interval '91 days', null::timestamptz), (repeat('2', 64), '留著：過期沒多久', interval '89 days', null),
      (repeat('3', 64), '留著：用過的', interval '200 days', now() - interval '201 days')) v(code, tag, age, used);`

const LEFT = {
  launches: ["name || '：' || coalesce(first_message, '')", ['滿期：', '留著：第一句話']],
  partner_ops: ["name || '：' || coalesce(note, '')", ['滿期：', '留著：交接說明']],
  room_confirms: ["kind || '：' || summary", [`deploy：${GONE}`, 'deploy：留著']],
  room_card_requests: ["seq || '：' || summary", [`1：${GONE}`, '2：留著']],
  person_invites: ['ai_note', ['留著：用過的', '留著：過期沒多久']],
}

let db = null
before(async () => {
  if (skip) return
  db = keepUntilEnd(new PGlite())
  for (const sql of [SUPABASE_STUBS, ...migrationFiles().map(f => runnable(readMigration(f))), SEED]) await db.exec(sql)
})
const rows = async sql => (await db.query(sql)).rows
const left = async (table, col) => (await rows(`select ${col} v from relay.${table} order by 1`)).map(r => r.v).sort()
const jobs = () => rows(`select jobname, command from cron.job where jobname in (${JOBS.map(j => `'${j}'`).join(', ')}) order by jobid`)

test('#7385 每天的清理：滿 90 天就刪掉第一句話、交接說明、確認與補卡的摘要，那筆紀錄本身留著；過期滿 90 天又沒人用過的邀請整筆刪；沒滿的與用過的邀請不動', { skip }, async () => {
  for (const [table, [col, keep]] of Object.entries(LEFT)) assert.notDeepEqual(await left(table, col), [...keep].sort(), `${table} 的測試資料沒有滿期的內容`)
  const list = await jobs()
  assert.deepEqual(list.map(j => j.jobname), JOBS)
  for (let day = 0; day < 2; day++) {
    for (const j of list) await db.exec(j.command)
    for (const [table, [col, keep]] of Object.entries(LEFT)) assert.deepEqual(await left(table, col), [...keep].sort(), table)
  }
})

test('#7385 回復檔把排程拿掉，其他清理還在', { skip }, async () => {
  const before = (await rows('select jobname from cron.job')).length
  await db.exec(runnable(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)))
  assert.deepEqual(await jobs(), [])
  assert.equal((await rows('select jobname from cron.job')).length, before - JOBS.length)
})

test('#7385 部署程式認得這張會刪資料，會停下來等擁有者同意', () => {
  assert.deepEqual(destructiveParts(readMigration(F)), ['刪資料列'])
})
