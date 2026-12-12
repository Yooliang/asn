begin;

create or replace function relay.new_device_check(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  n relay.nodes%rowtype;
  v_what text;
  v_body text;
  v_res jsonb;
  v_desktop boolean;
  v_has_old boolean;
begin
  perform pg_advisory_xact_lock(hashtext('new_device_check:' || coalesce(p_node, '')));
  select * into n from relay.nodes where id = p_node and status = 'active';
  if not found
     or n.platform is null
     or coalesce(n.kind, '') in ('web', 'cloud')
     or coalesce(n.created_via, '') = 'cloud-invite'
     or n.replace_asked_at is not null
     or n.new_device_noticed_at is not null
     or n.created_at <= now() - relay.device_replace_new_within()
     or n.owner_user is null
     or not public.asn_user_owns_node(n.owner_user, n.id) then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_desktop := n.platform in ('windows', 'macos', 'linux');
  v_has_old := exists (select 1 from relay.device_replace_old_nodes(p_node));
  if not v_desktop and not v_has_old then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_what := case when n.platform in ('android', 'ios') then '手機' else '電腦' end;
  v_body := '有一台新的' || v_what || '連上了：' || relay.device_label(n.id) || '。'
    || case when v_has_old then '它是用來取代舊設備的話，到設定 → 設備處理。' else '' end;
  v_res := public.asn_relay_send_notice(n.id, 'new_device', v_body, 1, relay.device_replace_new_within());
  if v_res is not null and v_res ->> 'notify' = 'sent' then
    update relay.nodes set new_device_noticed_at = now() where id = n.id;
  end if;
  return jsonb_build_object('ok', true, 'notify', coalesce(v_res ->> 'notify', 'failed'));
end;
$function$;
revoke all on function relay.new_device_check(text) from public, anon, authenticated;

create or replace function public.asn_relay_set_platform(p_node text, p_platform text, p_closed_reason text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  return relay.node_platform_write(p_node, p_platform, p_closed_reason, true, false, true);
end;
$function$;
revoke all on function public.asn_relay_set_platform(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_set_platform(text, text, text) to service_role;

commit;
