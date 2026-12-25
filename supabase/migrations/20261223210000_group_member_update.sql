begin;

create or replace function public.asn_relay_group_member_update(p_user uuid, p_node text, p_room text, p_ref uuid, p_ai_note text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  m relay.room_members%rowtype;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_ref is null or (p_ai_note is not null and (char_length(p_ai_note) not between 1 and 50 or p_ai_note ~ '[[:cntrl:]]')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  select * into m from relay.room_members x where x.room_id = p_room and x.member_ref = p_ref and x.left_at is null for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if m.member !~ '^~u:[0-9a-f-]{36}$' or m.member = v_hk then return jsonb_build_object('error', 'bad_request'); end if;
  if m.invited_by is distinct from p_user then return jsonb_build_object('error', 'not_inviter'); end if;
  update relay.room_members set ai_note = p_ai_note where room_id = p_room and member = m.member;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_group_member_update(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_member_update(uuid, text, text, uuid, text) to service_role;

commit;
