import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()

const F = '20261219020000_relay_purge_reply_fk.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#5167 靜態：回覆外鍵改成被回的信刪掉時清空，提交後才驗證；不動清理排程、不帶會被部署檢查當成刪資料的句子；回復檔換回原樣', () => {
  assert.match(mig, /set local lock_timeout = '5s';[\s\S]*drop constraint messages_reply_to_fkey;/)
  assert.match(mig, /foreign key \(reply_to\) references relay\.messages\(id\) on delete set null not valid;/)
  assert.ok(mig.lastIndexOf('validate constraint messages_reply_to_fkey') > mig.lastIndexOf('commit;'))
  assert.doesNotMatch(mig, /cron\.|delete from/)
  assert.deepEqual(destructiveParts(mig), [])
  assert.deepEqual(destructiveParts(down), [])
  assert.match(down, /foreign key \(reply_to\) references relay\.messages\(id\) not valid;/)
  assert.ok(down.lastIndexOf('validate constraint messages_reply_to_fkey') > down.lastIndexOf('commit;'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const M = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot(include) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc2', '筆電', 'k2', 'bell-nb', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
    insert into relay.messages(id, tenant_id, from_node, to_node, body, reply_to, created_at) values
      ('${M(1)}', '${T1}', 'pc1', 'pc2', '滿 91 天、被回過', null, now() - interval '91 days'),
      ('${M(2)}', '${T1}', 'pc2', 'pc1', '89 天前回第 1 封', '${M(1)}', now() - interval '89 days'),
      ('${M(3)}', '${T1}', 'pc1', 'pc2', '滿 95 天、沒人回', null, now() - interval '95 days'),
      ('${M(4)}', '${T1}', 'pc1', 'pc2', '昨天的信', null, now() - interval '1 day');
    insert into relay.rooms(id, name, created_by, tenant_id) values ('r1', '群組', 'pc1', '${T1}');
    insert into relay.room_messages(room_id, seq, from_member, trust, body, at) values
      ('r1', 1, 'pc1~a', 'member', '100 天前', now() - interval '100 days'),
      ('r1', 2, 'pc1~a', 'member', '今天', now());`)
  const rows = async sql => (await db.query(sql)).rows
  const runJob = async name => {
    const [job] = await rows(`select command from cron.job where jobname = '${name}'`)
    assert.ok(job, `${name} 沒有排程`)
    return db.exec(job.command)
  }
  return { db, rows, runJob }
}

test('#5167 實跑：有剛滿 90 天的信被 89 天前的信回過，每天的清理照樣刪掉兩張表該刪的，回覆那封留著、引用清空', { skip }, async () => {
  const { rows, runJob } = await boot(() => true)
  await runJob('relay-purge-90d')
  assert.deepEqual((await rows('select id, reply_to from relay.messages order by id')).map(r => [r.id, r.reply_to]), [[M(2), null], [M(4), null]])
  assert.deepEqual((await rows('select seq::int from relay.room_messages order by seq')).map(r => r.seq), [2])
})

test('#5167 實跑：外鍵還是舊的時，同一份資料讓整個清理失敗，沒人回的舊信和群組舊訊息也都留著', { skip }, async () => {
  const { rows, runJob } = await boot(f => f < F)
  await assert.rejects(runJob('relay-purge-90d'), /messages_reply_to_fkey/)
  assert.equal((await rows('select count(*)::int c from relay.messages'))[0].c, 4)
  assert.equal((await rows('select count(*)::int c from relay.room_messages'))[0].c, 2)
})

test('#5167 實跑：套完 migration 外鍵已驗證過；回復檔套回去外鍵回到原樣', { skip }, async () => {
  const { db, rows } = await boot(f => f <= F)
  const fk = async () => (await rows(`select convalidated, pg_get_constraintdef(oid) d from pg_constraint where conname = 'messages_reply_to_fkey'`))[0]
  assert.deepEqual(await fk(), { convalidated: true, d: 'FOREIGN KEY (reply_to) REFERENCES relay.messages(id) ON DELETE SET NULL' })
  await db.exec(runnable(down))
  assert.deepEqual(await fk(), { convalidated: true, d: 'FOREIGN KEY (reply_to) REFERENCES relay.messages(id)' })
})
