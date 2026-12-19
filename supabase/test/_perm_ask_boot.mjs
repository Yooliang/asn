import { track, fastPGlite } from './_pglite_close.mjs'
import fs from 'node:fs'

export const F = '20261215080000_perm_req_window_ask.sql'
export const DIR = new URL('../migrations/', import.meta.url)
export const rd = s => s.replace(/\r+\n/g, '\n')
export const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8')).replace(/create extension if not exists \w+[^;]*;/g, '')
export const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

export const PGlite = await fastPGlite()
export const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
export const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
export const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
export const PC = 'wrk9b2', PH = 'phn1a1', PH_OLD = 'phn2b2', OTHER = 'qqq3c4', OTHER_PH = 'qqq4d4'
export const HASH = 'a'.repeat(64), HASH2 = 'b'.repeat(64)
export const PNG_PUB = 'a'.repeat(43)
export const LOGIN_FULL = JSON.stringify([{ n: 1, label: '登入', kind: 'other' }])
export const TRUST_FULL = JSON.stringify([{ n: 1, label: 'Yes, I trust this folder', kind: 'allow_always' }, { n: 2, label: 'No, exit', kind: 'allow_always' }])
let seq = 0
export const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

export async function boot({ mutate = {}, upTo = f => f <= F } = {}) {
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
  for (const f of files.filter(upTo)) await db.exec(mutate[f] ? mutate[f](read(f)) : read(f))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');`)
  for (const [id, tenant, owner] of [[PH, T1, U1], [PH_OLD, T1, U1], [PC, T1, U1], [OTHER, T2, U2], [OTHER_PH, T2, U2]]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at)
      values ($1, $1, $2, $3, 'member', $4, $5, 'active', '電腦', now())`, [id, 'k-' + id, 'bell-' + id, tenant, owner])
    await db.query('insert into relay.device_keys(node, tenant_id, sign_pub) values ($1, $2, $3)', [id, tenant, PNG_PUB])
    await db.query("insert into relay.asn_presence(node, window_name, version, status) values ($1, $1, '0.3.30', 'online')", [id])
  }
  return db
}
export const rpc = async (db, fn, args = {}) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
export const caps = (db, node, c) => rpc(db, 'asn_relay_set_node_caps', { p_node: node, p_caps: JSON.stringify(c) })
export const launch = async (db, node, id = uuid()) => {
  await db.query(`insert into relay.launches(id, requested_by, node, profile, name, cwd, status, tenant_id) values ($1, $2, $2, 'p', 'n', '/x', 'taken', (select tenant_id from relay.nodes where id = $2))`, [id, node])
  return id
}
export const create = (db, o = {}) => rpc(db, 'asn_relay_perm_req_create', {
  p_node: o.node ?? PC, p_window_name: o.name ?? '小甲', p_prompt_text: o.text ?? 'Accessing workspace: /x', p_complete: true,
  p_options: JSON.stringify(o.options ?? [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }]), p_hash: o.hash ?? HASH,
  p_options_full: o.full === undefined ? TRUST_FULL : o.full, p_risk: null, p_full_len: null,
  ...(o.launch === undefined ? {} : { p_launch_id: o.launch }), ...(o.kind === undefined ? {} : { p_ask_kind: o.kind }),
})
export const list = (db, actor = PH, user = U1) => rpc(db, 'asn_relay_perm_req_list', { p_actor: actor, p_signed_user: user })
export const decide = (db, id, o = {}) => rpc(db, 'asn_relay_perm_req_decide', { p_actor: o.actor ?? PH, p_signed_user: o.user ?? U1, p_id: id, p_choice_n: o.n ?? 1, p_hash: o.hash ?? HASH })
export const take = (db, node = PC) => rpc(db, 'asn_relay_perm_req_take', { p_node: node })
export const ready = async o => {
  const db = await boot(o)
  await caps(db, PC, { ask_serve: 1 })
  await caps(db, PH, { ask_show: 1 })
  return db
}

