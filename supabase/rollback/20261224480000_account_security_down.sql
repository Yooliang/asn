begin;

drop function if exists public.asn_account_settings(uuid, integer, boolean, jsonb);
create or replace function public.asn_account_settings(p_user uuid, p_ai_wake_limit integer default null, p_other_account_auto boolean default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_t from relay.tenants where owner_user = p_user;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_ai_wake_limit is not null and p_ai_wake_limit not between 0 and 200 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_ai_wake_limit is not null or p_other_account_auto is not null then
    update relay.tenants
      set features = coalesce(features, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('ai_wake_limit', p_ai_wake_limit, 'other_account_auto', p_other_account_auto))
      where id = v_t.id
      returning * into v_t;
  end if;
  return jsonb_build_object(
    'ai_wake_limit', case when (v_t.features->>'ai_wake_limit') ~ '^[0-9]{1,3}$' then least((v_t.features->>'ai_wake_limit')::int, 200) else 20 end,
    'other_account_auto', (v_t.features->'other_account_auto') is distinct from 'false'::jsonb);
end;
$function$;
revoke all on function public.asn_account_settings(uuid, integer, boolean) from public, anon, authenticated;
grant execute on function public.asn_account_settings(uuid, integer, boolean) to service_role;

create or replace function public.asn_relay_account_flags(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_on boolean;
begin
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('other_account_auto', false);
  end if;
  select (t.features->'other_account_auto') is distinct from 'false'::jsonb into v_on
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = p_node;
  return jsonb_build_object('other_account_auto', coalesce(v_on, false));
end;
$function$;
revoke all on function public.asn_relay_account_flags(text) from public, anon, authenticated;
grant execute on function public.asn_relay_account_flags(text) to service_role;

commit;
