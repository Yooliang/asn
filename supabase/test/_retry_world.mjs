import assert from 'node:assert/strict'
import { track, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha } from './_relay_entry.mjs'

const PGlite = await fastPGlite()
export const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

export const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
export const PHN = 'phn7a1', PC = 'wrk9b2', NEW = 'new3c4', CLD = 'cld5d6', GUEST = 'gst6e7'
export const PID = 'p_' + '1'.repeat(20)
export const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const phone = { as: 'key-phone', user: U1 }, pc = { as: 'key-pc' }, person = { user: U1 }, guest = { as: 'key-guest', user: U2 }
export const browser = { user: U1, web: { device: 'browser-device-0001', session: id(900) } }
export const get = (who, query = {}) => ({ ...who, method: 'GET', query })
export const post = (who, body = {}) => ({ ...who, body })

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
    await db.exec(`
      insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
      insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
      insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_via, avatar, avatar_updated_at, launcher, created_at) values
        ('${PHN}', '手機', '${sha('key-phone')}', 'bell-phone', 'member', '${T1}', '${U1}', 'active', '手機', 'android', now(), 'login-device', null, null, null, now() - interval '9 days'),
        ('${PC}', '工作機', '${sha('key-pc')}', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '工作機', 'windows', now(), 'login-device', 'data:image/webp;base64,AA==', now(), '{"profiles":[],"cwd_allow":[]}', now() - interval '9 days'),
        ('${NEW}', '新電腦', '${sha('key-new')}', 'bell-new', 'member', '${T1}', '${U1}', 'active', '新電腦', 'windows', now(), 'login-device', null, null, null, now()),
        ('${CLD}', '雲端', '${sha('key-cloud')}', 'bell-cloud', 'member', '${T1}', '${U1}', 'active', '雲端', null, now(), 'cloud-invite', null, null, null, now()),
        ('${GUEST}', '小美的手機', '${sha('key-guest')}', 'bell-guest', 'member', '${T2}', '${U2}', 'active', '手機', 'android', now(), 'login-device', null, null, null, now());
      update relay.nodes set kind = 'cloud' where id = '${CLD}';
      insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${PC}', 'p01', 'claude', now(), '${PID}');
      insert into relay.partners(partner_id, tenant_id, node, current_name, avatar, avatar_updated_at) values ('${PID}', '${T1}', '${PC}', 'p01', 'data:image/webp;base64,AA==', now());
      insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, to_agent, body, to_partner_id, person_user) values
        ('${id(1)}', '${T1}', '${PHN}', public.asn_person_alias('${U1}'), '${PC}', 'p01', '早安', '${PID}', '${U1}'), ('${id(2)}', '${T1}', '${PHN}', public.asn_person_alias('${U1}'), '${PC}', null, '給總機', null, '${U1}');
      insert into relay.partner_ops(id, tenant_id, requested_by, node, name, op) values ('${id(3)}', '${T1}', '${PHN}', '${PC}', 'p01', 'info');
      insert into relay.account_switches(id, tenant_id, requested_by, node, vendor, email, created_at) values ('${id(4)}', '${T1}', '${PHN}', '${PC}', 'claude', 'a@x.y', now() - interval '5 minutes');
      insert into relay.asn_user_accounts(user_id, vendor, account) values ('${U1}', 'claude', 'a@x.y');
      insert into relay.term_requests(id, tenant_id, node, kind, term_id, preview, body_hash, expires_at) values
        ('${id(5)}', '${T1}', '${PC}', 'send', 't1', 'ls', repeat('a', 64), now() + interval '5 minutes'), ('${id(6)}', '${T1}', '${PC}', 'send', 't2', 'ls', repeat('b', 64), now() - interval '1 minute');
      insert into relay.perm_requests(id, tenant_id, node, window_name, prompt_text, options, body_hash, expires_at) values
        ('${id(7)}', '${T1}', '${PC}', 'p01', '要不要', '["是","否"]', repeat('c', 64), now() + interval '5 minutes'), ('${id(8)}', '${T1}', '${PC}', 'p02', '過期', '["是","否"]', repeat('d', 64), now() - interval '1 minute');
      insert into relay.secret_requests(id, tenant_id, owner_user, requester_node, program, purpose, pub, status, cipher, expires_at) values
        ('${id(9)}', '${T1}', '${U1}', '${PC}', 'ssh', '登入', repeat('A', 43), 'pending', null, now() + interval '5 minutes'), ('${id(10)}', '${T1}', '${U1}', '${PC}', 'ssh', '舊的', repeat('B', 43), 'answered', repeat('x', 120), now() - interval '1 minute');
      insert into relay.fp_show_requests(id, tenant_id, node, requested_by, requester_node, status, expires_at) values ('${id(11)}', '${T1}', '${PC}', '${U1}', '${PHN}', 'pending', now() - interval '1 second');
      update relay.nodes set caps = '{"room_perm":1}', caps_at = now() where id = '${PC}';
      insert into relay.asn_presence(node, window_name, version, status) values ('${PC}', 'ASN', '0.4.0', 'online');
      insert into relay.reports(node, kind, payload, hash, size) select '${PC}', kind, '{}', repeat('a', 64), 2 from relay.report_kinds where enabled;
      insert into relay.device_keys(node, tenant_id, sign_pub, signed_by) values ('${PC}', '${T1}', repeat('A', 43), '${U1}');
      insert into relay.cloud_channels(parent_node, channel_key, channel_name) values ('${CLD}', 'c1', '頻道一');
      insert into relay.node_usage_hourly(node, hour, tasks_ok) values ('${PC}', date_trunc('hour', now()), 3);
      insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, message_id) values
        ('${id(12)}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 3, 'p/ready.bin', 'ready', '${id(1)}'), ('${id(13)}', '${T1}', '${PHN}', 'file', 'text/plain', 'b.txt', 3, 'p/pending.bin', 'pending', null);`)
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

export async function world() {
  const w = await relayWorld(track(new PGlite({ loadDataDir: await baseDump() })))
  await w.db.exec(`update relay.partner_ops set created_at = now() where id = '${id(3)}';
    ${[['term', 5], ['perm', 7], ['secret', 9]].map(([t, n]) => `update relay.${t}_requests set expires_at = now() + interval '5 minutes' where id = '${id(n)}';`).join(' ')}`)
  w.files.set('p/pending.bin', new Uint8Array(3))
  const ok = async (action, req) => { const r = await w.call(action, req); assert.equal(r.status, 200, `${action} ${JSON.stringify(r.body)}`); return r.body }
  const room = (await ok('group_create', post(phone, { name: '專案', ai: [`${PC}~p01`] }))).id
  const code = 'c'.repeat(32)
  const inv = await w.rpc('asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null,
    p_code_hash: sha(code), p_invitee: null, p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 5, p_exec_cards: 2 })
  assert.ok(!inv.error && !inv.data.error, JSON.stringify(inv))
  await ok('group_invite_accept', post(guest, { code }))
  const asked = (await ok('room_post', post(guest, { room, body: '@p01 請看一下' }))).seq
  return { ...w, ok, room, asked }
}
