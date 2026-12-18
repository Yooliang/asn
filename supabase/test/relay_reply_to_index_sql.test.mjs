import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SNAPSHOT_SQL, SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()

const F = '20261219030000_relay_messages_reply_to_idx.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const statements = sql => sql.split(';').map(s => s.trim()).filter(Boolean)

test('#5172 靜態：不鎖寫入的建索引不能在交易裡跑，所以不包 begin／commit、整支只放這一句；不寫 if not exists，重跑遇到同名索引會失敗；自動部署不會因為它停下；回復檔也只有一句', () => {
  assert.deepEqual(statements(mig), ['create index concurrently messages_reply_to_idx on relay.messages (reply_to) where reply_to is not null'])
  assert.deepEqual(statements(down), ['drop index concurrently if exists relay.messages_reply_to_idx'])
  assert.deepEqual(destructiveParts(mig), [])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const M = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot(include = () => true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc2', '筆電', 'k2', 'bell-nb', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
    insert into relay.messages(id, tenant_id, from_node, to_node, body, reply_to) values
      ('${M(1)}', '${T1}', 'pc1', 'pc2', '第一封', null),
      ('${M(2)}', '${T1}', 'pc2', 'pc1', '回第一封', '${M(1)}');
    analyze relay.messages;`)
  return db
}

const fkLookup = 'select 1 from only relay.messages x where $1 operator(pg_catalog.=) reply_to for key share of x'

test('#5172 套完全部 migration：回覆引用有部分索引，外鍵找「有沒有信回這封」走得到它（一般或點陣索引掃描都算），不必整表掃', { skip }, async () => {
  const db = await boot()
  const idx = await db.query(`select indexdef from pg_indexes where schemaname = 'relay' and indexname = 'messages_reply_to_idx'`)
  assert.deepEqual(idx.rows.map(r => r.indexdef), ['CREATE INDEX messages_reply_to_idx ON relay.messages USING btree (reply_to) WHERE (reply_to IS NOT NULL)'])
  const [, plan] = await db.exec(`set enable_seqscan = off; explain (generic_plan) ${fkLookup}`)
  assert.match(plan.rows.map(r => r['QUERY PLAN']).join('\n'), /Index Scan (on|using) messages_reply_to_idx[\s\S]*Index Cond: \(reply_to = \$1\)/)
})

test('#5172 中途失敗留下的壞索引：重跑這支會失敗，不會被當成已經做完；跑回復檔再重套才算好', { skip }, async () => {
  const db = await boot()
  await db.exec(`update pg_index set indisvalid = false where indexrelid = 'relay.messages_reply_to_idx'::regclass`)
  await assert.rejects(db.exec(runnable(mig)), /messages_reply_to_idx.*already exists/)
  await db.exec(down)
  await db.exec(runnable(mig))
  const valid = await db.query(`select indisvalid from pg_index where indexrelid = 'relay.messages_reply_to_idx'::regclass`)
  assert.deepEqual(valid.rows, [{ indisvalid: true }])
})

const snapshot = async db => (await db.query(fs.readFileSync(SNAPSHOT_SQL, 'utf8'))).rows[0].snapshot

test('#5172 回復檔：跑完後整份結構（函式、欄位、索引、約束）和沒套這支時一樣；建到一半連索引都沒留下時，回復檔照樣跑得過', { skip }, async () => {
  const before = await boot(f => f !== F)
  const after = await boot()
  await after.exec(down)
  assert.deepEqual(await snapshot(after), await snapshot(before))
  await after.exec(down)
  assert.deepEqual(await snapshot(after), await snapshot(before))
})
