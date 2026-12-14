// #2875 群組移出夥伴要留一句系統訊息：20261208210000_group_ai_remove_notice.sql
// 擁有者 12-07 回報：帶進有「把夥伴 X 帶進了群組。」，移出沒有任何提示。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止，呼叫真的建群組／帶進／移出函式。
// 拿掉修正會紅：函式換回上一版 → 訊息與鈴兩項都紅。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261208210000_group_ai_remove_notice.sql'
const PREV = '20261023170200_groups_p1a_actions.sql' // 本張之前最後一次定義移出函式的檔
const NAME = 'public.asn_relay_group_ai_remove'
const DIR = new URL('../migrations/', import.meta.url)
const rd = (s) => s.replace(/\r+\n/g, '\n')
const read = (f) => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const body = (sql) => {
  const s = sql.indexOf(`create or replace function ${NAME}(`)
  assert.ok(s >= 0, NAME)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}

test('靜態：回復檔逐字等於上一版；版本號沒撞；只開給 service_role', () => {
  assert.equal(files.filter((f) => f.startsWith('20261208210000_')).length, 1)
  const defines = files.filter((f) => f < F && read(f).includes(`create or replace function ${NAME}(`))
  assert.equal(defines.at(-1), PREV)
  assert.equal(body(read(`../rollback/${F.replace('.sql', '_down.sql')}`)), body(read(PREV)))
  assert.ok(read(F).includes(`revoke all on function ${NAME}(uuid, text, text, text) from public, anon, authenticated;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PHN = 'phn7a1', W1 = 'wrk9b2', W2 = 'wrk9b3'
const A = `${W1}~財務`, B = `${W2}~調查`

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files.filter((f) => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${W2}', '辦公室', 'k3', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '辦公室電腦');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '財務', 'claude', now()), ('${W2}', '調查', 'claude', now());`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map((k) => args[k]))).rows[0].r
}
const who = { p_user: U1, p_node: PHN }
const said = async (db, room) => (await db.query(`select from_kind, body from relay.room_messages where room_id = $1 order by seq`, [room])).rows.map((r) => `${r.from_kind}｜${r.body}`)
async function roomWith(db, ai) {
  const g = await rpc(db, 'asn_relay_group_create', { ...who, p_name: '移出測試', p_ai: [] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc(db, 'asn_relay_group_ai_add', { ...who, p_room: g.id, p_keys: ai })
  return g.id
}
const remove = (db, room, key, extra = {}) => rpc(db, 'asn_relay_group_ai_remove', { ...who, p_room: room, p_key: key, ...extra })

test('實跑：移出後群組裡有一句和帶進對稱的系統訊息；帶進與移出的兩句都在', { skip }, async () => {
  const db = await boot()
  const room = await roomWith(db, [A, B])
  assert.equal((await remove(db, room, B)).ok, true)
  assert.deepEqual(await said(db, room), [
    'system｜擁有者 把夥伴 財務 帶進了群組。',
    'system｜擁有者 把夥伴 調查 帶進了群組。',
    'system｜擁有者 把夥伴 調查 移出了群組。',
  ])
})

test('實跑：回傳要按鈴的電腦，含被移出那位的', { skip }, async () => {
  const db = await boot()
  const room = await roomWith(db, [A, B])
  const res = await remove(db, room, B)
  assert.deepEqual([...res.bell_topics].sort(), ['bell-p1', 'bell-w1', 'bell-w2'])
})

// 上一支分不出取鈴的先後：真人成員是 ~u: 時，他名下每台電腦本來就都在鈴裡。
// 舊式群組的真人是 ~owner，鈴只看夥伴所在的電腦；移出之後才取，那台就漏掉了。
test('實跑：舊式群組移出某台唯一的夥伴，那台仍要按鈴（鈴在移出前取）', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.nodes set role = 'owner' where id = '${PHN}'`) // 舊的建群組函式只收主人節點
  const made = await rpc(db, 'asn_relay_room_create', { p_actor: PHN, p_id: 'legacy1', p_name: '舊式群組', p_members: [A, B] })
  assert.equal(made.id, 'legacy1', JSON.stringify(made))
  const res = await remove(db, 'legacy1', B)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual([...res.bell_topics].sort(), ['bell-w1', 'bell-w2'])
})

test('實跑：沒有真的移出就什麼都不寫（重按第二次、不在群組的、真人成員鍵）', { skip }, async () => {
  const db = await boot()
  const room = await roomWith(db, [A])
  await remove(db, room, A)
  const before = await said(db, room)
  for (const key of [A, B, `~u:${U1}`]) assert.equal((await remove(db, room, key)).error, 'not_found', key)
  assert.deepEqual(await said(db, room), before)
})
