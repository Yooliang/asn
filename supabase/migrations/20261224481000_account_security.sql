begin;

drop function if exists public.asn_account_settings(uuid, integer, boolean);
create or replace function public.asn_account_settings(p_user uuid, p_ai_wake_limit integer default null, p_other_account_auto boolean default null, p_security jsonb default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_sec jsonb;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_t from relay.tenants where owner_user = p_user for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_ai_wake_limit is not null and p_ai_wake_limit not between 0 and 200 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_security is not null and (jsonb_typeof(p_security) <> 'object' or p_security = '{}'::jsonb) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_security is not null and exists (select 1 from jsonb_each(p_security) e where e.key !~ '^[a-z][a-z_]{0,39}$' or jsonb_typeof(e.value) <> 'boolean') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_sec := case when jsonb_typeof(v_t.features->'security') = 'object' then v_t.features->'security' else '{}'::jsonb end;
  if p_security is not null and (select count(*) from jsonb_object_keys(v_sec || p_security)) > 32 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_ai_wake_limit is not null or p_other_account_auto is not null or p_security is not null then
    update relay.tenants
      set features = coalesce(features, '{}'::jsonb)
        || jsonb_strip_nulls(jsonb_build_object('ai_wake_limit', p_ai_wake_limit, 'other_account_auto', p_other_account_auto))
        || case when p_security is null then '{}'::jsonb else jsonb_build_object('security', v_sec || p_security) end
      where id = v_t.id
      returning * into v_t;
  end if;
  return jsonb_build_object(
    'ai_wake_limit', case when (v_t.features->>'ai_wake_limit') ~ '^[0-9]{1,3}$' then least((v_t.features->>'ai_wake_limit')::int, 200) else 20 end,
    'other_account_auto', (v_t.features->'other_account_auto') is distinct from 'false'::jsonb,
    'security', case when jsonb_typeof(v_t.features->'security') = 'object' then v_t.features->'security' else '{}'::jsonb end);
end;
$function$;
revoke all on function public.asn_account_settings(uuid, integer, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.asn_account_settings(uuid, integer, boolean, jsonb) to service_role;

create or replace function public.asn_relay_account_flags(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_on boolean;
  v_sec jsonb;
begin
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('other_account_auto', false, 'security', '{}'::jsonb);
  end if;
  select (t.features->'other_account_auto') is distinct from 'false'::jsonb,
      case when jsonb_typeof(t.features->'security') = 'object' then t.features->'security' else '{}'::jsonb end
    into v_on, v_sec
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = p_node;
  return jsonb_build_object('other_account_auto', coalesce(v_on, false), 'security', coalesce(v_sec, '{}'::jsonb));
end;
$function$;
revoke all on function public.asn_relay_account_flags(text) from public, anon, authenticated;
grant execute on function public.asn_relay_account_flags(text) to service_role;

commit;
