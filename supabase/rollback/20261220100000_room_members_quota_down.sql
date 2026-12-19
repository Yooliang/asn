begin;

create or replace function public.asn_relay_group_members(p_node text, p_agent text, p_room text, p_owner boolean, p_signed_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
begin
  if v_key is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not relay.room_can(p_room, p_node, v_key) then
    return jsonb_build_object('error', 'not_member');
  end if;
  return jsonb_build_object('key', v_key,
    'room', (select jsonb_build_object('id', r.id, 'name', r.name, 'auto_prefixes', to_jsonb(r.auto_prefixes),
                                       'external', relay.room_has_external(r.id))
             from relay.rooms r where r.id = p_room),
    'members', relay.room_members_view(p_room, relay.member_tenant(v_key, (select r.tenant_id from relay.rooms r where r.id = p_room))));
end;
$function$;

revoke all on function public.asn_relay_group_members(text, text, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_members(text, text, text, boolean, uuid) to service_role;

drop function if exists relay.room_members_with_quota(text, jsonb);

commit;
