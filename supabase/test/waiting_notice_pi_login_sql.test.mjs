import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261230201000_waiting_notice_pi_login.sql'
const PREV = '20261219040000_waiting_notice_external_imports_title.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const NOTICE = 'public.asn_relay_waiting_notice'
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2'
const PI = 'p_00000000000000000594'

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
      ('${PC}', '家用機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
    update relay.nodes set last_seen_at = now() where id = '${PC}';`)
  await db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, '小派')`, [PI, T1, PC])
  return db
}

async function notice(db, tool, detail, id = null) {
  await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = (await db.query(`select ${NOTICE}($1, $2, 'login', $3, $4, $5) r`, [PC, '小派', detail, tool, id])).rows[0].r
  assert.equal(res.notify, 'sent', JSON.stringify(res))
  const rows = (await db.query(`select distinct body, kind, about_partner_id about from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [PC])).rows
  assert.equal(rows.length, 1, JSON.stringify(rows))
  return rows[0]
}

test('靜態：接在上一版後面、權限照舊、回復檔就是上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV)
  assert.equal(down, read(PREV))
  const strip = s => s.replace(/ {6}if p_tool = 'pi' then\n.*\n {6}end if;\n/, '').replace("and (p_kind in (", 'and p_kind in (').replace(" or (p_kind = 'login' and p_tool = 'pi')) then", ' then')
  assert.equal(strip(read(F)), read(PREV))
})

test('實跑：pi 登入失效寫出哪一家、怎麼重新登入；Claude 的那句不變', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await notice(db, null, null), { body: '家用機：「小派」Claude 登入過期，要重新登入。', kind: 'notice:waiting_login', about: null })
  const say = { anthropic: ' Anthropic ', 'openai-codex': ' OpenAI Codex ', openai: ' OpenAI ', xai: ' xAI ', google: ' Google ', deepseek: ' DeepSeek ', minimax: ' MiniMax ', qwen: ' Qwen ', 'github-copilot': ' github-copilot ', 沒聽過: '', 'invalid_grant: x': '' }
  for (const [provider, name] of Object.entries(say)) {
    assert.deepEqual(await notice(db, 'pi', provider), { body: `家用機：「小派」在 pi 裡的${name}登入失效，請到它的視窗輸入 /login 重新登入。`, kind: 'notice:waiting_login', about: null })
  }
})

test('實跑：帶夥伴編號的 pi 通知記下是哪一位，按鈕才知道他好了沒；Claude 的照舊不記', { skip }, async () => {
  const db = await boot()
  assert.equal((await notice(db, 'pi', 'anthropic', PI)).about, PI)
  assert.equal((await notice(db, null, null, PI)).about, null)
  assert.equal((await db.query(`select ${NOTICE}($1, $2, 'login', 'anthropic', 'pi', $3) r`, [PC, '小派', 'p_0000000000000000dead'])).rows[0].r.error, 'not_found')
})

closeAtEnd()
