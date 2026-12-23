begin;

create or replace function relay.result_code_ok(p_code text, p_params jsonb)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when p_code is null then p_params is null
    when char_length(p_code) > 80 or p_code !~ '^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$' then false
    when p_params is null then true
    when jsonb_typeof(p_params) <> 'object' or octet_length(p_params::text) > 1000 then false
    else not exists (
      select 1 from jsonb_each(p_params) e
      where e.key !~ '^[a-z][a-z0-9_]{0,29}$'
         or jsonb_typeof(e.value) not in ('string', 'number')
         or e.value #>> '{}' ~ '[[:cntrl:]]')
  end;
$function$;
revoke all on function relay.result_code_ok(text, jsonb) from public, anon, authenticated;

alter table relay.setup_requests add column if not exists code text;
alter table relay.setup_requests add column if not exists params jsonb;
alter table relay.setup_requests add column if not exists replaced_code text;
alter table relay.asn_update_requests add column if not exists code text;
alter table relay.asn_update_requests add column if not exists params jsonb;

drop function if exists public.asn_relay_setup_result(text, boolean, text, text);
create or replace function public.asn_relay_setup_result(p_node text, p_ok boolean, p_detail text, p_replaced text default null, p_code text default null, p_params jsonb default null, p_replaced_code text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_detail text := left(regexp_replace(coalesce(p_detail, ''), '[[:cntrl:]]', ' ', 'g'), 200);
  v_replaced text := left(regexp_replace(coalesce(p_replaced, ''), '[[:cntrl:]]', ' ', 'g'), 200);
begin
  if p_ok is null or not relay.result_code_ok(p_code, p_params) or not relay.result_code_ok(p_replaced_code, null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.setup_requests
     set status = case when p_ok then 'done' else 'failed' end,
         detail = nullif(btrim(v_detail), ''), replaced = nullif(btrim(v_replaced), ''),
         code = p_code, params = p_params, replaced_code = p_replaced_code, updated_at = now(), requester_phone = null
   where node = p_node and status = 'taken';
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_setup_result(text, boolean, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.asn_relay_setup_result(text, boolean, text, text, text, jsonb, text) to service_role;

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
  update relay.setup_requests set status = 'failed', detail = '電腦沒有回報結果，已逾時', code = 'setup:no_report', params = null, replaced_code = null, updated_at = now(), requester_phone = null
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
    update relay.setup_requests set status = 'failed', detail = '這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN', code = 'setup:relogin_outdated', params = null, replaced_code = null, updated_at = now(), requester_phone = null where node = p_node;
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

create or replace function public.asn_setup_status(p_user uuid)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id,
    'setup', case
      when r.node is null then null
      when r.status = 'pending' and r.requested_at <= now() - interval '10 minutes' then null
      when r.status = 'taken' and r.updated_at <= now() - interval '40 minutes' then jsonb_build_object('state', 'failed', 'detail', '電腦沒有回報結果，已逾時', 'replaced', null, 'at', r.updated_at, 'code', 'setup:no_report', 'params', null, 'replaced_code', null)
      when r.status in ('done', 'failed') then jsonb_build_object('state', r.status, 'detail', r.detail, 'replaced', r.replaced, 'at', r.updated_at, 'code', r.code, 'params', r.params, 'replaced_code', r.replaced_code)
      else jsonb_build_object('state', r.status, 'detail', r.detail, 'replaced', r.replaced, 'at', r.updated_at)
    end
  ) order by n.id), '[]'::jsonb)
  from relay.nodes n left join relay.setup_requests r on r.node = n.id
  where n.owner_user = p_user and n.status = 'active' and coalesce(n.kind, '') <> 'web';
$function$;
revoke all on function public.asn_setup_status(uuid) from public, anon, authenticated;
grant execute on function public.asn_setup_status(uuid) to service_role;

create or replace function public.asn_setup_code_fetch(p_user uuid, p_rid text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r relay.setup_requests%rowtype;
  v_pub text;
begin
  if p_user is null or p_rid is null or p_rid !~ '^[A-Za-z0-9_-]{22}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_r from relay.setup_requests where rid = p_rid and requested_by = p_user for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_r.expires_at <= now() then
    update relay.setup_requests set cipher = null where rid = p_rid;
    return jsonb_build_object('state', 'expired');
  end if;
  if v_r.delivered_at is not null then
    return jsonb_build_object('state', 'delivered');
  end if;
  if v_r.cipher is null then
    if v_r.status in ('done', 'failed') then
      return jsonb_build_object('state', 'waiting', 'status', v_r.status, 'detail', v_r.detail, 'code', v_r.code, 'params', v_r.params);
    end if;
    return jsonb_build_object('state', 'waiting', 'status', v_r.status, 'detail', v_r.detail);
  end if;
  select sign_pub into v_pub from relay.device_keys where node = v_r.node;
  update relay.setup_requests set cipher = null, delivered_at = now() where rid = p_rid;
  return jsonb_build_object('state', 'ready', 't_node', v_r.node, 't_sign_pub', v_pub,
    't_eph_pub', v_r.t_eph_pub, 'cipher', v_r.cipher, 't_sig', v_r.t_sig);
end;
$function$;
revoke all on function public.asn_setup_code_fetch(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_setup_code_fetch(uuid, text) to service_role;

drop function if exists public.asn_relay_asn_update_result(text, boolean, text);
create or replace function public.asn_relay_asn_update_result(p_node text, p_ok boolean, p_detail text, p_code text default null, p_params jsonb default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_detail text := left(regexp_replace(coalesce(p_detail, ''), '[[:cntrl:]]', ' ', 'g'), 200);
begin
  if p_ok is null or not relay.result_code_ok(p_code, p_params) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_ok then
    delete from relay.asn_update_requests where node = p_node and status = 'taken';
  else
    update relay.asn_update_requests set status = 'failed', detail = nullif(btrim(v_detail), ''), code = p_code, params = p_params, updated_at = now()
      where node = p_node and status = 'taken';
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_asn_update_result(text, boolean, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_update_result(text, boolean, text, text, jsonb) to service_role;

create or replace function public.asn_update_status(p_user uuid)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id,
    'update', case when r.node is null or r.requested_at <= now() - interval '30 minutes' then null
                   when r.status = 'failed' then jsonb_build_object('state', r.status, 'detail', r.detail, 'at', r.requested_at, 'code', r.code, 'params', r.params)
                   else jsonb_build_object('state', r.status, 'detail', r.detail, 'at', r.requested_at) end
  ) order by n.id), '[]'::jsonb)
  from relay.nodes n left join relay.asn_update_requests r on r.node = n.id
  where n.owner_user = p_user and n.status = 'active' and coalesce(n.kind, '') <> 'web';
$function$;
revoke all on function public.asn_update_status(uuid) from public, anon, authenticated;
grant execute on function public.asn_update_status(uuid) to service_role;

commit;
