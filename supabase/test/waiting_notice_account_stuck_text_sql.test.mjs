import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261216180000_waiting_notice_account_stuck_text.sql'
const PREV = '20261216020000_waiting_notice_drop_partner_down.sql'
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
const OLD = "when 'account_stuck' then '停在換帳號的畫面，ASN 沒有按完' end;"
const NEW = "when 'account_stuck' then '停在換帳號的畫面' end;"

test('靜態：交易內、權限照舊、不動表；只改 account_stuck 的一句；回復檔本體＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261216180000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |alter table|create policy|truncate|delete from|update relay\.(?!messages set about_partner_id)/i)
    assert.ok(f.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function ${SIG} to service_role;`))
  }
  const prev = body(read(PREV))
  assert.ok(prev.includes(OLD), '前提：上一版是舊句子')
  assert.equal(body(mig), prev.replace(OLD, NEW))
  assert.equal(body(down), prev, '回復檔換回上一版')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1'

async function boot(include = f => f <= F) {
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
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android');
    update relay.nodes set last_seen_at = now() where id in ('${PC}', '${PH}');
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PH}', '手機', '0.3.0', 'online', now());`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
async function notice(db, kind) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = await one(db, `${NOTICE}($1, $2, $3, $4, $5)`, [PC, 'asn雯', kind, null, null])
  const rows = (await db.query(`select distinct kind, body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [PC])).rows
  return { res, rows }
}

test('account_stuck 的通知不再說「沒有按完」（拿掉本張會紅）', { skip }, async () => {
  const { res, rows } = await notice(await boot(), 'account_stuck')
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  assert.deepEqual(rows, [{ kind: 'notice:account_stuck', body: '30家用：夥伴「asn雯」停在換帳號的畫面，請自己選。' }])
})

test('已替你選繼續的那一則不變；回復檔套得回舊句子', { skip }, async () => {
  const db = await boot()
  assert.deepEqual((await notice(db, 'account_continued')).rows, [{ kind: 'notice:account_continued', body: '30家用：夥伴「asn雯」停在換帳號的畫面，ASN 已替你選繼續。不想自動選，到設定頁關掉。' }])
  await db.exec(down)
  assert.match((await notice(db, 'account_stuck')).rows[0].body, /ASN 沒有按完，請自己選。$/)
})

closeAtEnd()
