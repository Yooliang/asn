import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261219040000_waiting_notice_external_imports_title.sql'
const PREV = '20261218200000_waiting_notice_stuck_screen_title.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const NOTICE = 'public.asn_relay_waiting_notice'
const SIG = `${NOTICE}(text, text, text, text, text, text)`
const body = sql => {
  const s = sql.indexOf(`create or replace function ${NOTICE}(`)
  assert.ok(s >= 0, NOTICE)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 10) + 11)
}
const OLD = "when 'trust' then '停在信任資料夾的詢問超過 5 分鐘'"
const NEW = "when 'external_imports' then '停在要不要匯入資料夾外的檔的詢問超過 5 分鐘'"
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2'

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
  for (const f of files.filter(f => f <= F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
    update relay.nodes set last_seen_at = now() where id = '${PC}';`)
  return db
}

async function stuck(db, tool) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = (await db.query(`select ${NOTICE}($1, $2, $3, $4, $5) r`, [PC, 'asn雯', 'stuck_prompt', '等你回答：問題\n❯ 1. 紅色', tool])).rows[0].r
  const rows = (await db.query(`select distinct body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [PC])).rows
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  assert.equal(rows.length, 1, JSON.stringify(rows))
  return rows[0].body.split('\n')[0]
}


test('靜態：交易內、權限照舊、不動表；只多一種標題；回復檔本體＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261219040000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |alter table|create policy|truncate|delete from/i)
    assert.ok(f.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function ${SIG} to service_role;`))
  }
  const prev = body(read(PREV))
  assert.ok(prev.includes(OLD), '前提：上一版有信任資料夾的標題')
  assert.equal(body(mig), prev.replace(OLD, `${OLD} ${NEW}`))
  assert.equal(body(down), prev, '回復檔換回上一版')
})

test('匯入資料夾外的檔：標題照畫面寫，不寫確認框（拿掉本張會紅）', { skip }, async () => {
  const db = await boot()
  assert.equal(await stuck(db, 'external_imports'), '30家用：夥伴「asn雯」停在要不要匯入資料夾外的檔的詢問超過 5 分鐘')
  assert.equal(await stuck(db, 'trust'), '30家用：夥伴「asn雯」停在信任資料夾的詢問超過 5 分鐘')
})

test('回復檔套得回上一版：匯入資料夾外的檔又變回確認框', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.equal(await stuck(db, 'external_imports'), '30家用：夥伴「asn雯」卡在確認框超過 5 分鐘')
})

closeAtEnd()
