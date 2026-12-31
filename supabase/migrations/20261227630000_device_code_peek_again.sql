begin;

set local lock_timeout = '5s';

create or replace function public.asn_device_code_peek(p_user uuid, p_user_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_code relay.device_codes%rowtype;
  v_name text;
  v_joined jsonb;
  v_more jsonb := '{}'::jsonb;
begin
  if p_user is null or p_user_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) from relay.device_code_attempts where user_id = p_user and at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into v_code from relay.device_codes
    where user_hash = p_user_hash and expires_at > now()
      and (status = 'pending' or (status in ('approved', 'consumed') and approved_user = p_user));
  if found and v_code.status <> 'pending' then
    select jsonb_build_object('id', n.id, 'name', coalesce(nullif(left(btrim(regexp_replace(coalesce(n.name, ''), '[[:cntrl:]]', '', 'g')), 40), ''), relay.device_label(n.id)),
             'bind_vendor', v_code.bind_vendor, 'bind_account', v_code.bind_account)
      into v_joined
      from relay.nodes n
     where n.id = v_code.node_id and n.owner_user = p_user and n.status = 'active'
       and (v_code.for_node is null or exists (
             select 1 from relay.device_keys k where k.node = v_code.for_node and k.sign_pub = v_code.for_pub and k.signed_by = p_user));
    v_more := jsonb_build_object('joined', v_joined);
  end if;
  if v_code.id is null or (v_code.status <> 'pending' and v_joined is null) then
    insert into relay.device_code_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_code');
  end if;
  if v_joined is not null and (relay.asn_ensure_tenant(p_user, null)).status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if v_code.for_node is not null then
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_name from relay.nodes where id = v_code.for_node;
    if not public.asn_user_owns_node(p_user, v_code.for_node) or not relay.asn_device_key_bind_target_ok(v_code.for_node) then
      insert into relay.device_code_attempts (user_id) values (p_user);
      return jsonb_build_object('error', 'invalid_code');
    end if;
    return jsonb_build_object(
      'kind', 'bind',
      'name', coalesce(nullif(v_name, ''), relay.device_label(v_code.for_node)),
      'age_s', greatest(floor(extract(epoch from now() - v_code.created_at)), 0)::integer,
      'replaces_key', exists (select 1 from relay.device_keys k where k.node = v_code.for_node and k.sign_pub <> v_code.for_pub)) || v_more;
  end if;
  return jsonb_build_object(
    'kind', coalesce(v_code.client_kind, 'host'),
    'name', v_code.client_name,
    'age_s', greatest(floor(extract(epoch from now() - v_code.created_at)), 0)::integer,
    'claim_vendor', v_code.claim_vendor,
    'claim_account', v_code.claim_account,
    'account_state', case when v_code.claim_vendor is null then null
      when exists (select 1 from relay.asn_user_accounts u
        where u.user_id = p_user and u.vendor = v_code.claim_vendor and u.account = v_code.claim_account)
      then 'existing' else 'new' end) || v_more;
end;
$function$;
revoke all on function public.asn_device_code_peek(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_peek(uuid, text) to service_role;

commit;
