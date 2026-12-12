import { track, fastPGlite } from './_pglite_close.mjs'
import fs from 'node:fs'

export const rd = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
export const FILES = {
  setup: '20261102140000_setup_requests.sql',
  watch: '20261102130000_inbox_watch.sql',
  plat: '20261102170000_node_platform_phone.sql',
  device: '20261112400000_setup_device_login.sql',
  codex: '20261113400000_setup_device_login_codex.sql',
  mode: '20261116200000_setup_mode.sql',
  secret: '20261117100000_secret_target.sql',
  strict: '20261118100000_setup_version_strict.sql',
  sessions: '20261119200000_web_sessions.sql',
  window: '20261123120000_online_window.sql',
  online: '20261208190000_node_online_rule.sql',
}
export const MIG_FILE = '20261212100000_setup_relogin_phone.sql'
export const DOWN_FILE = '20261212100000_setup_relogin_phone_down.sql'
export const GATE_FILE = '20261212130000_setup_relogin_phone_floor_0320.sql'
export const GATE_DOWN_FILE = '20261212130000_setup_relogin_phone_floor_0320_down.sql'
export const SRC = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, rd(`migrations/${f}`)]))
export const MIG = rd(`migrations/${MIG_FILE}`)
export const DOWN = rd(`rollback/${DOWN_FILE}`)
export const GATE = rd(`migrations/${GATE_FILE}`)
export const GATE_DOWN = rd(`rollback/${GATE_DOWN_FILE}`)

export const grab = (text, start) => {
  const i = text.toLowerCase().indexOf(start.toLowerCase())
  if (i < 0) throw new Error(`找不到 ${start}`)
  return text.slice(i, text.indexOf('$function$;', text.toLowerCase().indexOf('$function$', i) + 5) + '$function$;'.length)
}
export const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

export const PGlite = await fastPGlite()
export const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

export const U1 = '11111111-1111-1111-1111-111111111111'
export const U2 = '22222222-2222-2222-2222-222222222222'
export const RID = 'AAAAAAAAAAAAAAAAAAAAAA'
export const PUB = 'B'.repeat(43)
export const SIG = 'C'.repeat(86)
export const PROOF = 'ab'.repeat(32)
export const now = () => Math.floor(Date.now() / 1000)
export const body = (o = {}) => JSON.stringify({ v: 'asn-device-login-req-v1', rid: RID, t_node: 'PC', p_node: 'PH', vendor: 'claude', p_eph_pub: PUB, exp: now() + 600, ...o })
export const bodyV2 = (o = {}) => body({ v: 'asn-device-login-req-v2', pair_proof: PROOF, ...o })

const BASE = `create role service_role; create role anon; create role authenticated; create schema relay;
  create table relay.nodes(id text primary key, name text, machine text, kind text, status text default 'active', role text default 'member', owner_user uuid, last_seen_at timestamptz,
    platform text, launch_closed_reason text, inbox_hold_until timestamptz, tenant_id uuid, launcher jsonb, launcher_at timestamptz);
  alter table relay.nodes add constraint nodes_platform_check check (platform is null or platform in ('linux', 'windows', 'macos', 'android', 'ios'));
  create table relay.asn_presence(node text, window_name text default 'w', version text, updated_at timestamptz default now());
  create table relay.roster(node text, name text, seen_at timestamptz default now());
  create table relay.launches(id uuid primary key default gen_random_uuid(), tenant_id uuid, node text, profile text, name text, cwd text, status text, detail text,
    created_at timestamptz default now(), done_at timestamptz, model text, model_used text);
  create table relay.account_events(id bigint generated always as identity primary key, at timestamptz default now(), user_id uuid, event text not null, node text, detail jsonb);
  create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, from_agent text, to_node text, body text, created_at timestamptz default now(), acked_at timestamptz, fanout_id uuid);
  create table relay.device_keys(node text primary key, sign_pub text not null);
  create table relay.secret_requests(id uuid primary key default gen_random_uuid(), requester_node text, link text);
  create function public.asn_relay_secret_request(p_node text, p_pub text, p_program text, p_purpose text, p_ttl_seconds integer) returns jsonb language sql as $$ select jsonb_build_object('id', gen_random_uuid()) $$;
  create function public.asn_person_alias(p_user uuid) returns text language sql as $$ select 'u:' || substr(md5(p_user::text), 1, 12) $$;
  create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable as
    $$ select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
  create function public.asn_relay_send(p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid, p_expects_reply boolean, p_signed_user uuid, p_as_person boolean)
    returns jsonb language plpgsql as $$ begin insert into relay.messages(from_node, from_agent, to_node, body) values (p_from_node, p_from_agent, p_to_node, p_body); return jsonb_build_object('ok', true); end $$;`

export async function boot(stage = 'mig') {
  const db = track(new PGlite())
  await db.exec(BASE)
  const cut = (t, mark) => t.slice(0, t.indexOf(mark)) + '\ncommit;'
  for (const sql of [cut(SRC.setup, '-- 清理：'), cut(SRC.watch, '-- ===cron==='), SRC.plat, SRC.device, SRC.codex, SRC.mode, SRC.strict]) await db.exec(sql)
  await db.exec(SRC.secret.match(/alter table relay\.setup_requests add column if not exists requester_phone[^;]*;/)[0])
  await db.exec(grab(SRC.window, 'create or replace function relay.online_window()'))
  await db.exec(grab(SRC.sessions, 'create or replace function public.asn_relay_setup_poll('))
  await db.exec('drop function if exists public.asn_setup_request(uuid, text, text, text, text, text, text);')
  await db.exec(grab(SRC.window, 'CREATE OR REPLACE FUNCTION public.asn_setup_request('))
  await db.exec(grab(SRC.online, 'create or replace function relay.node_online('))
  await db.exec(grab(SRC.online, 'create or replace function public.asn_relay_launchers('))
  if (stage === 'mig' || stage === 'down') await db.exec(MIG)
  if (stage === 'down') await db.exec(DOWN)
  if (stage === 'gate' || stage === 'gatedown') await db.exec(MIG)
  if (stage === 'gate' || stage === 'gatedown') await db.exec(GATE)
  if (stage === 'gatedown') await db.exec(GATE_DOWN)
  const q = async (t, a) => (await db.query(t, a)).rows
  const node = async (id, o = {}) => {
    await db.query('insert into relay.nodes(id, owner_user, platform, last_seen_at, status) values ($1,$2,$3, now(), $4)', [id, o.owner ?? U1, o.platform ?? null, o.status ?? 'active'])
    if (o.version) await db.query('insert into relay.asn_presence(node, version) values ($1, $2)', [id, o.version])
    if (o.key) await db.query('insert into relay.device_keys(node, sign_pub) values ($1, $2)', [id, o.key])
    if (o.caps) await db.query("update relay.nodes set caps = $2::jsonb, caps_at = now() - ($3 || ' seconds')::interval where id = $1", [id, JSON.stringify(o.caps), String(o.capsAge ?? 0)])
  }
  const call = async (name, args) => (await q(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) r`, args))[0].r
  const req = async (o = {}) => (await q('select public.asn_setup_request(p_user => $1, p_node => $2, p_kind => $3, p_payload => $4, p_sig => $5, p_p_node => $6, p_mode => $7) r',
    [o.user ?? U1, o.node ?? 'PC', o.kind ?? 'claude', o.payload === undefined ? body() : o.payload, o.sig === undefined ? SIG : o.sig, o.p_node === undefined ? 'PH' : o.p_node, o.mode ?? 'relogin_phone']))[0].r
  const poll = async (n = 'PC', v = '9999.0.0') => (await q('select public.asn_relay_setup_poll($1, $2) r', [n, v]))[0].r
  const put = async (o = {}) => (await q('select public.asn_relay_setup_code_put($1,$2,$3,$4,$5) r', [o.node ?? 'PC', o.rid ?? RID, PUB, 'E'.repeat(200), 'D'.repeat(86)]))[0].r
  const openGate = async () => db.exec(`create or replace function relay.setup_relogin_phone_version_ok(p_version text) returns boolean language sql immutable set search_path to '' as $$ select relay.setup_version_ok(p_version) $$`)
  return { db, q, node, call, req, poll, put, openGate }
}

export async function ready(stage = 'mig', o = {}) {
  const h = await boot(stage)
  await h.node('PC', { version: o.version ?? '9999.0.0', key: 'T'.repeat(43), caps: stage === 'prev' ? undefined : o.caps === undefined ? { login_phone: 1 } : o.caps, capsAge: o.capsAge })
  await h.node('PH', { platform: 'linux', key: 'P'.repeat(43) })
  return h
}
