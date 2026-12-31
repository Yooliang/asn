import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_NOTE_TEXT } from '../../app/ui/lib/chat/chat-note.mjs'

closeAtEnd()
const F = '20261216080000_chat_note_partner_wording.sql'
const PREV = '20261209100000_chat_note_op_ask.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = sql => {
  const s = sql.indexOf('create or replace function relay.chat_note_text(')
  assert.ok(s >= 0)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}

test('靜態：只改 fail_consent、fail_unseen 兩句；回復檔等於上一版；只開 service_role', () => {
  assert.equal(files.filter(f => f.startsWith('20261216080000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes('create or replace function relay.chat_note_text(')).at(-1), PREV)
  const prev = body(read(PREV))
  const expected = prev
    .replace('允許我的其他設備替這台開新視窗', '允許我的其他設備替這台開新夥伴')
    .replace('沒有開新視窗（持續如此請到那台電腦檢查）', '沒有開新夥伴（持續如此請到那台電腦檢查）')
  assert.equal(body(mig), expected)
  assert.equal(body(down), prev, '回復檔換回上一版')
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop |alter table|create policy|truncate|delete from|update /i)
  }
  assert.ok(mig.includes('revoke all on function relay.chat_note_text(text) from public, anon, authenticated;'))
  assert.ok(mig.includes('grant execute on function relay.chat_note_text(text) to service_role;'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

test('實跑：套整鏈後兩句與畫面那份逐字相同，回復後回到舊句', { skip }, async () => {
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
  for (const code of ['fail_consent', 'fail_unseen']) {
    const r = await db.query('select relay.chat_note_text($1) t', [code])
    assert.equal(r.rows[0].t.replace('，再按一次就會重試', ''), CHAT_NOTE_TEXT[code].replace('允許我的其他設備替你的電腦開新夥伴', '允許我的其他設備替這台開新夥伴').replace('，再按一次就會重試', ''), code)
  }
  await db.exec(down)
  const r = await db.query("select relay.chat_note_text('fail_unseen') t")
  assert.ok(r.rows[0].t.includes('沒有開新視窗'), r.rows[0].t)
})
