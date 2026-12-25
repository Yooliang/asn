begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_group_leave(p_user uuid, p_node text, p_room text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  v_t uuid := relay.user_tenant(p_user);
  v_name text;
  v_bells text[];
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  v_bells := relay.room_bells(p_room);
  if relay.room_host(p_room) = p_user then
    if exists (select 1 from relay.room_members m where m.room_id = p_room and m.left_at is null and m.member like '~u:%' and m.member <> v_hk) then
      return jsonb_build_object('error', 'host_must_transfer');
    end if;
    update relay.rooms set archived_at = now() where id = p_room;
  end if;
  v_name := relay.room_display_name(p_room, v_hk);
  perform relay.group_system_msg(p_room, v_hk, v_name || ' 離開了群組。');
  update relay.room_members m set left_at = now()
    where m.room_id = p_room and m.left_at is null
      and (m.member = v_hk or (m.member !~ '^~' and relay.member_tenant(m.member, null) is not distinct from v_t));
  return jsonb_build_object('ok', true, 'bell_topics', to_jsonb(v_bells));
end;
$function$;

commit;
