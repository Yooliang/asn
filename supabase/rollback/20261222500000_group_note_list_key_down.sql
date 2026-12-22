begin;

create or replace function public.asn_relay_group_note_list(p_user uuid, p_node text, p_room text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
begin
  if not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if relay.room_human_member(p_room, p_user) is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  return jsonb_build_object('notes', coalesce((
    select jsonb_agg(jsonb_build_object('member', m.member, 'name', m.display_name, 'perm', m.perm, 'ai_note', m.ai_note) order by m.joined_at, m.member)
      from relay.room_members m
     where m.room_id = p_room and m.invited_by = p_user and m.left_at is null), '[]'::jsonb));
end;
$function$;

commit;
