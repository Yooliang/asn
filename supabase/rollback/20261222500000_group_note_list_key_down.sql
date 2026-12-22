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
    select jsonb_agg(jsonb_build_object('member', m.member, 'name', m.display_name, 'perm', m.perm, 'ai_note', m.ai_note,
             'cards', coalesce((
               select jsonb_agg(jsonb_build_object('ai', a.member, 'name', relay.room_display_name(p_room, a.member), 'partner_id', a.pid)
                                || relay.ai_card_left(a.pid, split_part(a.member, '~', 1), substr(m.member, 4)::uuid) order by a.joined_at, a.member)
                 from (select x.member, coalesce(x.partner_id, relay.room_member_partner(x.member)) pid, x.joined_at
                         from relay.room_members x
                        where x.room_id = p_room and x.left_at is null and position('~' in x.member) > 1
                          and relay.ai_owner(split_part(x.member, '~', 1)) = p_user) a
                where a.pid is not null), '[]'::jsonb)) order by m.joined_at, m.member)
      from relay.room_members m
     where m.room_id = p_room and m.invited_by = p_user and m.left_at is null), '[]'::jsonb));
end;
$function$;

commit;
