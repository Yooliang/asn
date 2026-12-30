begin;

create or replace function public.asn_relay_group_confirm_request(p_node text, p_agent text, p_room text, p_kind text, p_summary text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text := relay.room_caller_key(p_node, p_agent, false);
  v_sum text := btrim(coalesce(p_summary, ''));
  v_host uuid;
  v_hk text;
  v_id uuid;
  v_rt uuid;
  v_seq bigint;
  v_ru uuid;
begin
  if v_key is null or position('~' in v_key) = 0 then return jsonb_build_object('error', 'forbidden'); end if;
  if not relay.room_can(p_room, p_node, v_key) then return jsonb_build_object('error', 'not_member'); end if;
  if p_kind is null or p_kind not in ('data_change', 'deploy', 'spend', 'external_send', 'account_config', 'install_software', 'other') then
    return jsonb_build_object('error', 'bad_kind');
  end if;
  if char_length(v_sum) not between 1 and 500 then return jsonb_build_object('error', 'bad_request'); end if;
  if (select count(*) from relay.room_confirms c where c.room_id = p_room and c.requester = v_key and c.status = 'pending' and c.expires_at > now()) >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_host := relay.room_host(p_room);
  v_hk := case when v_host is null then null else relay.room_human_member(p_room, v_host) end;
  if v_hk is null then return jsonb_build_object('error', 'no_host'); end if;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_ru := (select t.owner_user from relay.tenants t where t.id = relay.member_tenant(v_key, v_rt));
  insert into relay.room_confirms (room_id, requester, requester_user, host_user, kind, summary)
    values (p_room, v_key, v_ru, v_host, p_kind, v_sum) returning id into v_id;
  v_seq := relay.room_append(p_room, v_key, 'member',
    '【待主持人確認 #' || substr(v_id::text, 1, 8) || '】' || relay.room_display_name(p_room, v_key)
      || '（' || coalesce(relay.room_owner_name(v_key, v_rt), '?') || '）要做危險操作（' || relay.confirm_kind_label(p_kind) || '）：'
      || v_sum || '。請主持人在群組回覆確認；確認前不會執行。',
    array[v_hk], 'ai', false, v_ru);
  update relay.room_confirms set request_seq = v_seq where id = v_id;
  return jsonb_build_object('id', v_id, 'short', substr(v_id::text, 1, 8), 'seq', v_seq, 'status', 'pending',
                            'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

create or replace function public.asn_relay_group_confirm_decide(p_user uuid, p_node text, p_room text, p_id uuid, p_approve boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  c relay.room_confirms%rowtype;
  v_hk text;
  v_seq bigint;
  v_short text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  select * into c from relay.room_confirms where id = p_id and room_id = p_room for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if c.host_user <> p_user then return jsonb_build_object('error', 'forbidden'); end if;
  if c.status <> 'pending' then return jsonb_build_object('error', 'already_decided'); end if;
  if c.expires_at <= now() then return jsonb_build_object('error', 'expired'); end if;
  v_short := substr(c.id::text, 1, 8);
  update relay.room_confirms set status = case when p_approve then 'approved' else 'denied' end,
    decided_at = now(), decided_by_user = p_user, signed = true where id = c.id;
  v_seq := relay.room_append(p_room, v_hk, 'owner',
    case when p_approve then '【主持人已確認 #' || v_short || '】可以執行：' || c.summary
         else '【主持人已拒絕 #' || v_short || '】不要執行：' || c.summary end,
    array[c.requester], 'human', false, p_user);
  update relay.room_confirms set decision_seq = v_seq where id = c.id;
  return jsonb_build_object('id', c.id, 'status', case when p_approve then 'approved' else 'denied' end, 'seq', v_seq,
                            'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_group_confirm_request(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_request(text, text, text, text, text) to service_role;
revoke all on function public.asn_relay_group_confirm_decide(uuid, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_decide(uuid, text, text, uuid, boolean) to service_role;

commit;
