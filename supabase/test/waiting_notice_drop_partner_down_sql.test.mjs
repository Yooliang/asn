import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261214000000_waiting_notice_drop_partner_down.sql'
const PREV = '20261209000000_notice_about_partner.sql'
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
const noComments = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--\s.*$/, '')).join('\n')
const PARTNER_DOWN_BRANCH = /\n {4}elsif p_kind = 'partner_down' then\n(?:.*\n)*?(?= {4}elsif )/

test('靜態：交易內、權限照舊、不動表；只拿掉 partner_down 的字樣與分支；回復檔本體＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261214000000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |alter table|create policy|truncate|delete from|update relay\.(?!messages set about_partner_id)/i)
    assert.ok(f.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function ${SIG} to service_role;`))
  }
  const prev = noComments(body(read(PREV)))
  assert.match(prev, PARTNER_DOWN_BRANCH, '前提：上一版有這個分支')
  const expected = prev.replace(" when 'partner_down' then '不在了'", '').replace(PARTNER_DOWN_BRANCH, '\n')
  assert.equal(body(mig), expected)
  assert.doesNotMatch(mig, /partner_down/)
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
async function notice(db, kind, detail = null, tool = null) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = await one(db, `${NOTICE}($1, $2, $3, $4, $5)`, [PC, 'asn雯', kind, detail, tool])
  const rows = (await db.query(`select to_node, kind, body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour' order by to_node`, [PC])).rows
  return { res, rows }
}

test('partner_down 套用後回 bad_request、什麼都不寄；套用前寄得出去（拿掉本張會紅）', { skip }, async () => {
  const before = await notice(await boot(f => f < F), 'partner_down', null, '2')
  assert.equal(before.res.notify, 'sent', JSON.stringify(before.res))
  assert.ok(before.rows.length, '前提：套用前真的會寄')
  const after = await notice(await boot(), 'partner_down', null, '2')
  assert.deepEqual(after.res, { error: 'bad_request' })
  assert.deepEqual(after.rows, [])
})

const OTHER_CALLS = [
  ['permission', null, 'Bash'], ['input', 'Pick one', null], ['other', null, null], ['login', null, null],
  ['stuck_prompt', 'Do you want to proceed?', null], ['forward_stuck', 'frame', '3'], ['forward_stuck_manual', 'no_id', '4'],
  ['handoff_wait', '25', '3'], ['account_continued', null, null], ['account_stuck', null, null],
]

test('其他等待種類套用前後的回應、種類、內文、收件設備都一樣', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, detail, tool] of OTHER_CALLS) {
    const x = await notice(before, kind, detail, tool)
    const y = await notice(after, kind, detail, tool)
    assert.ok(x.rows.length, kind)
    assert.deepEqual(y.rows, x.rows, kind)
    assert.deepEqual(y.res, x.res, kind)
  }
})

test('回復檔可套：套回後 partner_down 又寄得出去', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  const { res, rows } = await notice(db, 'partner_down', null, '3')
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  assert.match(rows[0].body, /等 3 位不在了/)
})

closeAtEnd()
