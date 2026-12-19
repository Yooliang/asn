import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = s => s.replace(/\r+\n/g, '\n')
const DIR = new URL('../migrations/', import.meta.url)
const F = '20261219160000_inbox_watch_quota_line.sql'
const mig = rd(fs.readFileSync(new URL(F, DIR), 'utf8'))
const pq = rd(fs.readFileSync(new URL('20261219150000_partner_quota.sql', DIR), 'utf8'))
const prev = rd(fs.readFileSync(new URL('20261124100000_unnamed_device_label.sql', DIR), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const fnBlock = s => {
  const i = s.indexOf('create or replace function public.asn_relay_inbox_watch(')
  const open = i + s.slice(i).search(/as \$function\$/i)
  return s.slice(i, s.indexOf('$function$;', open) + '$function$;'.length)
}
const noComment = s => s.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')

test('靜態：新版收信卡住監控只比上一版多了額度那一行；回復檔逐字換回上一版（去掉註釋行）', () => {
  const was = noComment(fnBlock(prev))
  const now = fnBlock(mig)
  assert.equal(noComment(fnBlock(down)), was)
  const drop = s => s.split('\n').filter(l => !/^\s*(v_quota text;|v_quota := )/.test(l)).join('\n').replaceAll(" || E'\\n' || v_quota", '')
  assert.equal(drop(now), drop(was))
  assert.equal((now.match(/v_quota/g) ?? []).length, 5)
  assert.match(now, /v_kind := 'stuck';\n\s+v_quota := public\.asn_relay_inbox_quota_line\(r\.id\);/)
  assert.match(now, /v_kind := 'remind';\n\s+v_quota := public\.asn_relay_inbox_quota_line\(r\.id\);/)
  assert.match(now, /'：收信可能卡住了'[^;]*\|\| v_quota;/)
  assert.match(now, /'：收信還是卡著'[^;]*\|\| v_quota;/)
  assert.doesNotMatch(fnBlock(now).split("'：收信恢復了'")[1].split('\n')[0], /v_quota/, '恢復的通知不帶額度')
  assert.doesNotMatch(mig, /cron\./, '排程不動：切正式寄信另開 migration')
})

test('靜態：額度那行的函式只授權 service_role；回復檔拿掉它', () => {
  assert.match(mig, /revoke all on function public\.asn_relay_inbox_quota_line\(text\) from public, anon, authenticated;/)
  assert.match(mig, /grant execute on function public\.asn_relay_inbox_quota_line\(text\) to service_role;/)
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.match(down, /drop function if exists public\.asn_relay_inbox_quota_line\(text\);/)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const HOUR = 3600_000

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create table relay.partners(partner_id text primary key, node text, engine text, current_session text);
    create table relay.partner_sessions(partner_id text, session_id text, usage_custom_config boolean);
    create table relay.asn_accounts(node text primary key, accounts jsonb not null default '[]', updated_at timestamptz not null default now());
    create table relay.asn_user_accounts(user_id uuid, vendor text, account text, windows jsonb not null default '[]', nodes jsonb not null default '[]');
    create table relay.messages(id uuid primary key default gen_random_uuid(), to_node text, to_partner_id text, created_at timestamptz default now(), acked_at timestamptz);
    insert into relay.nodes values ('B', 'active', '${U1}');`)
  await db.exec(pq)
  const fn = mig.slice(mig.indexOf('create or replace function public.asn_relay_inbox_quota_line('), mig.indexOf('create or replace function public.asn_relay_inbox_watch('))
  await db.exec(fn)
  return db
}
const line = async db => (await db.query(`select public.asn_relay_inbox_quota_line('B') r`)).rows[0].r
const addPartner = async (db, id, email, windows, { engine = 'claude', stuck = true, acked = true } = {}) => {
  await db.query(`insert into relay.partners values ($1, 'B', $2, 's' || $1 || '0000')`, [id, engine])
  await db.query(`insert into relay.asn_accounts values ('B', $1::jsonb) on conflict (node) do update set accounts = relay.asn_accounts.accounts || excluded.accounts`, [JSON.stringify([{ vendor: engine, email, current: true }])])
  await db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, $2, $3, $4::jsonb)`, [U1, engine, email, JSON.stringify(windows)])
  if (stuck) await db.query(`insert into relay.messages(to_node, to_partner_id, created_at) values ('B', $1, now() - interval '20 minutes')`, [id])
  if (acked) await db.query(`insert into relay.messages(to_node, to_partner_id, created_at, acked_at) values ('B', $1, now() - interval '2 days', now() - interval '2 days')`, [id])
}
const w = (pct, readMs, resetMs) => ({ name: 'weekly', left_pct: pct, read_at: iso(readMs), read_node: 'B', resets_at: iso(resetMs) })

test('卡住的夥伴用完額度：寫用完、哪一窗、何時重置；額度正常也講一聲', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await addPartner(db, 'p_out', 'out@x.tw', [w(0, now - 60_000, now + 20 * HOUR)])
  assert.match(await line(db), /^額度：用完（每週額度，\d\d\/\d\d \d\d:\d\d 重置）$/)
  const db2 = await setup()
  await addPartner(db2, 'p_ok', 'ok@x.tw', [w(60, now - 60_000, now + 20 * HOUR)])
  assert.equal(await line(db2), '額度：正常')
})

test('同一個帳號不重複寫；不同帳號用完的排前面；太舊與查不到照實寫', { skip }, async () => {
  const db = await setup()
  const now = Date.now()
  await addPartner(db, 'p_a', 'same@x.tw', [w(0, now - 60_000, now + 20 * HOUR)])
  await db.query(`insert into relay.partners values ('p_b', 'B', 'claude', 'sp_b00000')`)
  await db.query(`insert into relay.messages(to_node, to_partner_id, created_at) values ('B', 'p_b', now() - interval '20 minutes')`)
  await db.query(`insert into relay.messages(to_node, to_partner_id, created_at, acked_at) values ('B', 'p_b', now() - interval '2 days', now() - interval '2 days')`)
  assert.match(await line(db), /^額度：用完（/, '同廠牌同台只有一個現用帳號，兩位夥伴合成一句')
  assert.equal((await line(db)).split('、').length, 1)
  const db2 = await setup()
  await addPartner(db2, 'p_old', 'old@x.tw', [w(50, now - 7 * HOUR, now + 20 * HOUR)])
  assert.match(await line(db2), /^額度：查不到最新資料（上次讀取 \d\d\/\d\d \d\d:\d\d）$/)
  const db3 = await setup()
  await addPartner(db3, 'p_ds', 'x@x.tw', [], { engine: 'deepseek' })
  assert.equal(await line(db3), '額度：查不到')
})

test('額度函式出錯：只寫查不到，不丟例外連累監控的狀態更新', { skip }, async () => {
  const db = await setup()
  await addPartner(db, 'p_x', 'x@x.tw', [w(0, Date.now() - 60_000, Date.now() + 20 * HOUR)])
  await db.exec(`create or replace function public.asn_relay_partner_quota(p_partner text) returns jsonb language plpgsql as $$ begin raise exception 'boom'; end $$;`)
  assert.equal(await line(db), '額度：查不到')
})

test('沒有卡住的夥伴編號、或不存在的夥伴（從沒確認過信）：寫查不到，不寫正常', { skip }, async () => {
  const db = await setup()
  assert.equal(await line(db), '額度：查不到')
  const now = Date.now()
  await addPartner(db, 'p_ghost', 'g@x.tw', [w(80, now - 60_000, now + 20 * HOUR)], { acked: false })
  assert.equal(await line(db), '額度：查不到')
})

closeAtEnd()
