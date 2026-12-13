begin;

create or replace function public.asn_relay_group_rename(p_user uuid, p_node text, p_room text, p_title text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_hk text;
  v_name text := btrim(coalesce(p_title, ''));
  v_old text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if relay.room_host(p_room) is distinct from p_user then return jsonb_build_object('error', 'not_host'); end if;
  if char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]]' then return jsonb_build_object('error', 'bad_request'); end if;
  select r.name into v_old from relay.rooms r where r.id = p_room and r.archived_at is null for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if v_old = v_name then return jsonb_build_object('ok', true, 'name', v_name); end if;
  update relay.rooms set name = v_name where id = p_room;
  perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 把群組名稱改為「' || v_name || '」。');
  return jsonb_build_object('ok', true, 'name', v_name, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_group_rename(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_rename(uuid, text, text, text) to service_role;

commit;
