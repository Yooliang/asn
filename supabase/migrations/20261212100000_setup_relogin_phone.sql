begin;

alter table relay.setup_requests drop constraint if exists setup_requests_mode_check;
alter table relay.setup_requests add constraint setup_requests_mode_check check (mode in ('install', 'relogin', 'relogin_phone'));

alter table relay.nodes add column if not exists caps jsonb constraint nodes_caps_object check (caps is null or jsonb_typeof(caps) = 'object');
alter table relay.nodes add column if not exists caps_at timestamptz;

create or replace function relay.setup_relogin_phone_version_ok(p_version text)
 returns boolean language sql immutable set search_path to ''
as $function$
  select relay.setup_version_ok(p_version)
     and coalesce(
       string_to_array(substring(p_version from '^([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})(?![0-9])'), '.')::int[] >= array[9999, 0, 0],
       false);
$function$;
revoke all on function relay.setup_relogin_phone_version_ok(text) from public, anon, authenticated;

create or replace function relay.node_cap_fresh(p_node text, p_cap text)
 returns boolean language sql stable set search_path to ''
as $function$
  select coalesce((
    select n.caps_at > now() - relay.online_window()
       and (n.caps ->> p_cap) ~ '^([1-9]|[1-9][0-9])$'
    from relay.nodes n
    where n.id = p_node and n.status = 'active'
  ), false);
$function$;
revoke all on function relay.node_cap_fresh(text, text) from public, anon, authenticated;

create or replace function public.asn_relay_set_node_caps(p_node text, p_caps jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_k text;
  v_n int;
begin
  if p_caps is null or jsonb_typeof(p_caps) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_k in select jsonb_object_keys(p_caps) loop
    if v_k <> 'login_phone'
       or jsonb_typeof(p_caps -> v_k) <> 'number'
       or (p_caps ->> v_k) !~ '^([1-9]|[1-9][0-9])$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  update relay.nodes set caps = p_caps, caps_at = now() where id = p_node and status = 'active';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;

create or replace function public.asn_device_key_get(p_user uuid, p_node text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_pub text;
begin
  if p_user is null or p_node is null or not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select sign_pub into v_pub from relay.device_keys where node = p_node;
  if v_pub is null then
    return jsonb_build_object('error', 'no_key');
  end if;
  return jsonb_build_object('sign_pub', v_pub);
end;
$function$;
revoke all on function public.asn_device_key_get(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_device_key_get(uuid, text) to service_role;

alter table relay.setup_requests drop constraint if exists setup_requests_device_ck;
alter table relay.setup_requests add constraint setup_requests_device_ck check (
  (rid is null or rid ~ '^[A-Za-z0-9_-]{22}$')
  and (req_payload is null or char_length(req_payload) <= 1024)
  and (req_sig is null or req_sig ~ '^[A-Za-z0-9_-]{86}$')
  and (req_p_node is null or req_p_node ~ '^[A-Za-z0-9_-]{1,32}$')
  and (t_eph_pub is null or t_eph_pub ~ '^[A-Za-z0-9_-]{43}$')
  and (cipher is null or (char_length(cipher) between 16 and 4096 and cipher ~ '^[A-Za-z0-9_-]+$'))
  and (t_sig is null or t_sig ~ '^[A-Za-z0-9_-]{86}$')
  and (case when kind in ('codex', 'grok') or (kind = 'claude' and mode = 'relogin_phone')
            then rid is not null and req_payload is not null and req_sig is not null and req_p_node is not null and expires_at is not null
            else rid is null and req_payload is null and req_sig is null and req_p_node is null and cipher is null and t_sig is null end)
);

CREATE OR REPLACE FUNCTION public.asn_setup_request(p_user uuid, p_node text, p_kind text DEFAULT 'claude'::text, p_payload text DEFAULT NULL::text, p_sig text DEFAULT NULL::text, p_p_node text DEFAULT NULL::text, p_mode text DEFAULT 'install'::text, p_requester_phone text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_r relay.setup_requests%rowtype;
  v_j jsonb;
  v_rid text;
  v_exp numeric;
  v_device boolean := coalesce(p_kind in ('codex', 'grok'), false) or coalesce(p_kind = 'claude' and p_mode = 'relogin_phone', false);
  v_phone text;
begin
  if p_kind is null or p_kind not in ('claude', 'codex', 'agy', 'grok') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_mode is null or p_mode not in ('install', 'relogin', 'relogin_phone') or (p_mode in ('relogin', 'relogin_phone') and p_kind <> 'claude') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active' and owner_user = p_user) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if exists (select 1 from relay.nodes where id = p_node and (platform in ('android', 'ios') or coalesce(kind, '') = 'web')) then
    return jsonb_build_object('error', 'unsupported_platform');
  end if;
  if v_device then
    if p_payload is null or p_sig is null or p_p_node is null
       or char_length(p_payload) > 1024 or p_sig !~ '^[A-Za-z0-9_-]{86}$' or p_p_node !~ '^[A-Za-z0-9_-]{1,32}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.nodes where id = p_p_node and status = 'active' and owner_user = p_user)
       or not exists (select 1 from relay.device_keys where node = p_p_node) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    begin
      v_j := p_payload::jsonb;
    exception when others then
      return jsonb_build_object('error', 'bad_request');
    end;
    v_rid := v_j ->> 'rid';
    if jsonb_typeof(v_j) is distinct from 'object'
       or coalesce(v_j ->> 'v', '') not in ('asn-device-login-req-v1', 'asn-device-login-req-v2')
       or (p_mode <> 'relogin_phone' and v_j ->> 'v' = 'asn-device-login-req-v2')
       or (v_j ->> 'v' = 'asn-device-login-req-v2' and coalesce(v_j ->> 'pair_proof', '') !~ '^[0-9a-f]{64}$')
       or v_j ->> 't_node' is distinct from p_node
       or v_j ->> 'p_node' is distinct from p_p_node
       or v_j ->> 'vendor' is distinct from p_kind
       or coalesce(v_rid, '') !~ '^[A-Za-z0-9_-]{22}$'
       or coalesce(v_j ->> 'p_eph_pub', '') !~ '^[A-Za-z0-9_-]{43}$'
       or jsonb_typeof(v_j -> 'exp') is distinct from 'number' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_exp := (v_j ->> 'exp')::numeric;
    if v_exp <= extract(epoch from now()) or v_exp > extract(epoch from now()) + 960 then
      return jsonb_build_object('error', 'bad_request');
    end if;
  elsif p_payload is not null or p_sig is not null or p_p_node is not null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window()) then
    return jsonb_build_object('error', 'asn_offline');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window() and relay.setup_kind_version_ok(version, p_kind)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin' and not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window() and relay.setup_relogin_version_ok(version)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin_phone' and not relay.node_cap_fresh(p_node, 'login_phone') then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin_phone' and not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window() and relay.setup_relogin_phone_version_ok(version)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  perform pg_advisory_xact_lock(hashtext('setup_request:' || p_user::text));
  select * into v_r from relay.setup_requests where node = p_node for update;
  if found and ((v_r.status = 'pending' and v_r.requested_at > now() - interval '10 minutes')
             or (v_r.status = 'taken' and v_r.updated_at > now() - interval '40 minutes')) then
    return jsonb_build_object('ok', true, 'already', true, 'state', v_r.status, 'kind', v_r.kind, 'mode', v_r.mode);
  end if;
  if found and v_r.status = 'failed' and v_r.updated_at > now() - interval '1 minute' then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if (select count(*) from relay.account_events where user_id = p_user and event = 'setup_requested' and at > now() - interval '1 hour') >= 6 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if v_device and exists (select 1 from relay.setup_requests where rid = v_rid) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_phone := case when p_kind = 'claude' and exists (select 1 from relay.nodes where id = p_requester_phone and status = 'active' and owner_user = p_user and platform in ('android', 'ios')) then p_requester_phone end;
  insert into relay.setup_requests (node, requested_by, kind, status, detail, replaced, requested_at, updated_at,
                                    rid, req_payload, req_sig, req_p_node, t_eph_pub, cipher, t_sig, cipher_put_at, delivered_at, expires_at, mode, requester_phone)
    values (p_node, p_user, p_kind, 'pending', null, null, now(), now(),
            case when v_device then v_rid end, case when v_device then p_payload end, case when v_device then p_sig end,
            case when v_device then p_p_node end, null, null, null, null, null,
            case when v_device then to_timestamp(v_exp) end, p_mode, v_phone)
  on conflict (node) do update
    set requested_by = excluded.requested_by, kind = excluded.kind, status = 'pending', detail = null, replaced = null,
        requested_at = excluded.requested_at, updated_at = excluded.updated_at,
        rid = excluded.rid, req_payload = excluded.req_payload, req_sig = excluded.req_sig, req_p_node = excluded.req_p_node,
        t_eph_pub = null, cipher = null, t_sig = null, cipher_put_at = null, delivered_at = null, expires_at = excluded.expires_at,
        mode = excluded.mode, requester_phone = excluded.requester_phone;
  insert into relay.account_events (user_id, event, node) values (p_user, 'setup_requested', p_node);
  return jsonb_build_object('ok', true, 'already', false, 'state', 'pending');
end;
$function$;
revoke all on function public.asn_setup_request(uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_setup_request(uuid, text, text, text, text, text, text, text) to service_role;

create or replace function public.asn_relay_setup_poll(p_node text, p_version text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r relay.setup_requests%rowtype;
  v_pub text;
begin
  delete from relay.setup_requests where node = p_node and status = 'pending'
    and (requested_at <= now() - interval '10 minutes' or (expires_at is not null and expires_at <= now()));
  update relay.setup_requests set status = 'failed', detail = '電腦沒有回報結果，已逾時', updated_at = now(), requester_phone = null
    where node = p_node and status = 'taken' and updated_at <= now() - interval '40 minutes';
  update relay.setup_requests set cipher = null where node = p_node and cipher is not null and expires_at <= now();
  if exists (select 1 from relay.nodes where id = p_node and (platform in ('android', 'ios') or coalesce(kind, '') = 'web')) then
    return jsonb_build_object('requested', false);
  end if;
  select * into v_r from relay.setup_requests where node = p_node for update;
  if not found or v_r.status <> 'pending' then
    return jsonb_build_object('requested', false);
  end if;
  if not relay.setup_kind_version_ok(p_version, v_r.kind) then
    return jsonb_build_object('requested', false);
  end if;
  if v_r.mode = 'relogin' and not relay.setup_relogin_version_ok(p_version) then
    update relay.setup_requests set status = 'failed', detail = '這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN', updated_at = now(), requester_phone = null where node = p_node;
    return jsonb_build_object('requested', false);
  end if;
  if v_r.mode = 'relogin_phone' and not relay.setup_relogin_phone_version_ok(p_version) then
    return jsonb_build_object('requested', false);
  end if;
  update relay.setup_requests set status = 'taken', updated_at = now() where node = p_node;
  if v_r.kind not in ('codex', 'grok') and v_r.mode <> 'relogin_phone' then
    return jsonb_build_object('requested', true, 'requested_by', v_r.requested_by, 'kind', v_r.kind, 'mode', v_r.mode);
  end if;
  select sign_pub into v_pub from relay.device_keys where node = v_r.req_p_node;
  return jsonb_build_object('requested', true, 'requested_by', v_r.requested_by, 'kind', v_r.kind, 'mode', v_r.mode,
    'rid', v_r.rid, 'payload', v_r.req_payload, 'sig', v_r.req_sig, 'p_node', v_r.req_p_node, 'p_sign_pub', v_pub,
    'expires_at', floor(extract(epoch from v_r.expires_at)));
end;
$function$;
revoke all on function public.asn_relay_setup_poll(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_setup_poll(text, text) to service_role;

create or replace function public.asn_relay_setup_code_put(p_node text, p_rid text, p_t_eph_pub text, p_cipher text, p_t_sig text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n int;
begin
  if p_rid is null or p_rid !~ '^[A-Za-z0-9_-]{22}$'
     or p_t_eph_pub is null or p_t_eph_pub !~ '^[A-Za-z0-9_-]{43}$'
     or p_cipher is null or char_length(p_cipher) not between 16 and 4096 or p_cipher !~ '^[A-Za-z0-9_-]+$'
     or p_t_sig is null or p_t_sig !~ '^[A-Za-z0-9_-]{86}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.setup_requests
     set t_eph_pub = p_t_eph_pub, cipher = p_cipher, t_sig = p_t_sig, cipher_put_at = now(), updated_at = now()
   where node = p_node and rid = p_rid and (kind in ('codex', 'grok') or (kind = 'claude' and mode = 'relogin_phone')) and status = 'taken'
     and cipher is null and cipher_put_at is null and delivered_at is null and expires_at > now();
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_setup_code_put(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_setup_code_put(text, text, text, text, text) to service_role;

create or replace function public.asn_relay_launchers(p_actor text, p_ids uuid[], p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_mach jsonb; v_recent jsonb; v_t uuid;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'node', n.id, 'name', n.name, 'machine', n.machine, 'launcher', n.launcher, 'launcher_at', n.launcher_at,
      'platform', n.platform, 'launch_closed_reason', n.launch_closed_reason,
      'caps', case when n.caps_at > now() - relay.online_window() then n.caps end,
      'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)
    into v_mach from relay.nodes n
    where n.status = 'active' and (n.launcher is not null or n.platform is not null or n.launch_closed_reason is not null)
      and n.tenant_id is not distinct from v_t;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'node', l.node, 'profile', l.profile, 'name', l.name, 'cwd', l.cwd,
      'status', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes' then 'failed' else l.status end,
      'detail', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes'
                     then '機器橋 2 分鐘內沒有取走（電腦可能沒開或橋沒在跑）' else l.detail end,
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used) order by l.created_at desc), '[]'::jsonb)
    into v_recent from (
      select * from relay.launches
      where tenant_id is not distinct from v_t
        and ((p_ids is null and created_at > now() - interval '7 days') or id = any(p_ids))
      order by created_at desc limit 30
    ) l;
  return jsonb_build_object('machines', v_mach, 'launches', v_recent);
end;
$function$;
revoke all on function public.asn_relay_launchers(text, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_launchers(text, uuid[], uuid) to service_role;

commit;
