begin;

create or replace function public.asn_relay_group_member_remove(p_user uuid, p_node text, p_room text, p_ref uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  v_target text;
  v_tu uuid;
  v_tt uuid;
  v_bells text[];
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_ref is null then return jsonb_build_object('error', 'bad_request'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if relay.room_host(p_room) is distinct from p_user then return jsonb_build_object('error', 'not_host_remove'); end if;
  select m.member into v_target from relay.room_members m
    where m.room_id = p_room and m.member_ref = p_ref and m.left_at is null;
  if v_target is null then return jsonb_build_object('error', 'not_found'); end if;
  if v_target = v_hk then return jsonb_build_object('error', 'host_must_transfer'); end if;
  if v_target !~ '^~u:[0-9a-f-]{36}$' then return jsonb_build_object('error', 'bad_request'); end if;
  v_tu := substr(v_target, 4)::uuid;
  v_tt := relay.user_tenant(v_tu);
  v_bells := relay.room_bells(p_room);
  perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_target) || ' 已移出群組。');
  update relay.room_members m set left_at = now()
    where m.room_id = p_room and m.left_at is null
      and (m.member = v_target or (v_tt is not null and m.member !~ '^~' and relay.member_tenant(m.member, null) is not distinct from v_tt));
  return jsonb_build_object('ok', true, 'bell_topics', to_jsonb(v_bells));
end;
$function$;

revoke all on function public.asn_relay_group_member_remove(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_member_remove(uuid, text, text, uuid) to service_role;

commit;
