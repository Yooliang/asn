import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261218200000_waiting_notice_stuck_screen_title.sql'
const PREV = '20261216180000_waiting_notice_account_stuck_text.sql'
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
const OLD = "when 'stuck_prompt' then '卡在確認框超過 5 分鐘'"
const TITLES = {
  trust: '停在信任資料夾的詢問超過 5 分鐘',
  question: '在等你回答問題超過 5 分鐘',
  question_view: '在等你回答問題超過 5 分鐘',
  plan_approval: '停在計畫等你決定要不要開始超過 5 分鐘',
  attention: '停在要你選的畫面超過 5 分鐘',
}

test('靜態：後台收的畫面代號＝標題表的代號，少一個就會悄悄變回確認框', () => {
  const ts = fs.readFileSync(new URL('../functions/_shared/waiting_notice.ts', import.meta.url), 'utf8')
  const m = ts.match(/const STUCK_SCREENS = new Set\(\[([^\]]*)\]\)/)
  assert.ok(m, '找不到 STUCK_SCREENS')
  assert.deepEqual([...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]).sort(), [...Object.keys(TITLES), 'external_imports'].sort())
})

test('靜態：交易內、權限照舊、不動表；只改卡住提示的標題；回復檔本體＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261218200000_')).length, 1, '版本號沒撞')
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
  assert.ok(prev.includes(OLD), '前提：上一版只有一種標題')
  const cases = Object.entries(TITLES).map(([code, t]) => `when '${code}' then '${t}'`).join(' ')
  assert.equal(body(mig), prev.replace(OLD, `when 'stuck_prompt' then case p_tool ${cases} else '卡在確認框超過 5 分鐘' end`))
  assert.equal(body(down), prev, '回復檔換回上一版')
})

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

test('停在信任資料夾、提問、計畫、問句選單：標題照畫面寫，不寫確認框（拿掉本張會紅）', { skip }, async () => {
  const db = await boot()
  for (const [code, title] of Object.entries(TITLES)) assert.equal(await stuck(db, code), `30家用：夥伴「asn雯」${title}`, code)
})

test('確認框、切換模型框（不帶代號）與看不懂的代號照舊；回復檔套得回舊標題', { skip }, async () => {
  const db = await boot()
  for (const tool of [null, 'permission', 'switch_model', 'Bash']) assert.equal(await stuck(db, tool), '30家用：夥伴「asn雯」卡在確認框超過 5 分鐘', String(tool))
  await db.exec(down)
  assert.equal(await stuck(db, 'trust'), '30家用：夥伴「asn雯」卡在確認框超過 5 分鐘')
})

closeAtEnd()
