begin;

create or replace function public.asn_relay_group_note_list(p_user uuid, p_node text, p_room text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_me text;
  v_rt uuid;
  v_reader uuid;
begin
  if not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_me := relay.room_human_member(p_room, p_user);
  if v_me is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  select r.tenant_id into v_rt from relay.rooms r where r.id = p_room;
  v_reader := relay.member_tenant(v_me, v_rt);
  return jsonb_build_object('notes', coalesce((
    select jsonb_agg(jsonb_build_object('key', relay.room_ext_key(p_room, m.member, v_reader, v_rt), 'name', m.display_name, 'perm', m.perm, 'ai_note', m.ai_note,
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
