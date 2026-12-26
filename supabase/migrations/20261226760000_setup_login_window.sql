begin;

alter table relay.setup_requests drop constraint if exists setup_requests_kind_check;
alter table relay.setup_requests add constraint setup_requests_kind_check check (kind in ('claude', 'codex', 'agy', 'grok', 'pi'));
alter table relay.setup_requests drop constraint if exists setup_requests_mode_check;
alter table relay.setup_requests add constraint setup_requests_mode_check check (mode in ('install', 'relogin', 'relogin_phone', 'login_window'));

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
    if v_k not in ('login_phone', 'ask_serve', 'ask_show', 'cloud_presence', 'room_perm', 'login_window')
       or jsonb_typeof(p_caps -> v_k) <> 'number'
       or (p_caps ->> v_k) !~ '^([1-9]|[1-9][0-9])$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  update relay.nodes set caps = p_caps, caps_at = now()
    where id = p_node and status = 'active'
      and (caps is distinct from p_caps or caps_at is null or caps_at <= now() - relay.online_window() * 3);
  get diagnostics v_n = row_count;
  if v_n = 0 and not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;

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
  if p_kind is null or p_kind not in ('claude', 'codex', 'agy', 'grok', 'pi') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_mode is null or p_mode not in ('install', 'relogin', 'relogin_phone', 'login_window') or (p_mode in ('relogin', 'relogin_phone') and p_kind <> 'claude') or (p_mode = 'login_window') <> (p_kind = 'pi') then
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
  if p_mode = 'login_window' and not relay.node_cap_fresh(p_node, 'login_window') then
    return jsonb_build_object('error', 'login_window_unavailable');
  end if;
  if p_mode <> 'login_window' and not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window() and relay.setup_kind_version_ok(version, p_kind)) then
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
  if v_r.mode = 'login_window' and not relay.node_cap_fresh(p_node, 'login_window') then
    update relay.setup_requests set status = 'failed', detail = '那台電腦開不了登入視窗，請到那台電腦登入', updated_at = now(), requester_phone = null where node = p_node;
    return jsonb_build_object('requested', false);
  end if;
  if v_r.mode <> 'login_window' and not relay.setup_kind_version_ok(p_version, v_r.kind) then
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

commit;
