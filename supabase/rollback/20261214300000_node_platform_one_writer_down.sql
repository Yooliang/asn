begin;

create or replace function public.asn_relay_set_platform(p_node text, p_platform text, p_closed_reason text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare v_reason text;
begin
  v_reason := nullif(btrim(regexp_replace(coalesce(p_closed_reason, ''), '[[:cntrl:]]', ' ', 'g')), '');
  if v_reason is not null then
    v_reason := btrim(left(v_reason, 120));
  end if;
  update relay.nodes set
      platform = case when p_platform in ('linux', 'windows', 'macos') then p_platform end,
      launch_closed_reason = v_reason
    where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_platform(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_set_platform(text, text, text) to service_role;

create or replace function public.asn_relay_set_node_platform(p_node text, p_platform text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_prev text;
  v_found boolean;
  v_owner uuid;
begin
  if p_platform is null or p_platform not in ('linux', 'windows', 'macos', 'android', 'ios') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select platform into v_prev from relay.nodes where id = p_node and status = 'active';
  v_found := found;
  if v_found and v_prev is null then
    select platform into v_prev from relay.nodes where id = p_node and status = 'active' for update;
    v_found := found;
  end if;
  update relay.nodes set platform = p_platform where id = p_node and status = 'active' and platform is distinct from p_platform;
  if v_found and v_prev is null then
    begin
      perform relay.new_device_check(p_node);
    exception when others then
      raise warning 'new_device_check: node % failed: %', p_node, sqlerrm;
      begin
        select owner_user into v_owner from relay.nodes where id = p_node;
        if v_owner is not null then
          insert into relay.account_events (user_id, event, node, detail)
            values (v_owner, 'new_device_check_failed', p_node, jsonb_build_object('error', sqlerrm));
        end if;
      exception when others then
        null;
      end;
    end;
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_platform(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_platform(text, text) to service_role;

drop function if exists relay.node_platform_write(text, text, text, boolean, boolean, boolean);

commit;
