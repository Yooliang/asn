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
    select jsonb_agg(jsonb_build_object('key', relay.room_ext_key(p_room, h.member, v_reader, v_rt), 'name', h.display_name,
             'invited_by_me', h.mine,
             'perm', case when h.mine then h.perm end, 'ai_note', case when h.mine then h.ai_note end,
             'cards', coalesce((
               select jsonb_agg(jsonb_build_object('ai', a.member, 'name', relay.room_display_name(p_room, a.member), 'partner_id', a.pid)
                                || relay.ai_card_left(a.pid, split_part(a.member, '~', 1), h.user_id) order by a.joined_at, a.member)
                 from (select x.member, coalesce(x.partner_id, relay.room_member_partner(x.member)) pid, x.joined_at
                         from relay.room_members x
                        where x.room_id = p_room and x.left_at is null and position('~' in x.member) > 1
                          and relay.ai_owner(split_part(x.member, '~', 1)) = p_user) a
                where a.pid is not null), '[]'::jsonb)) order by h.joined_at, h.member)
      from (select m.member, m.display_name, m.perm, m.ai_note, m.joined_at, m.invited_by is not distinct from p_user mine,
                   case when m.member ~ '^~u:[0-9a-f-]{36}$' then substr(m.member, 4)::uuid end user_id
              from relay.room_members m
             where m.room_id = p_room and m.left_at is null and m.member ~ '^~u:[0-9a-f-]{36}$') h
     where h.user_id is distinct from p_user
       and (h.mine or exists (select 1 from relay.room_members x
                               where x.room_id = p_room and x.left_at is null and position('~' in x.member) > 1
                                 and relay.ai_owner(split_part(x.member, '~', 1)) = p_user
                                 and coalesce(x.partner_id, relay.room_member_partner(x.member)) is not null))), '[]'::jsonb));
end;
$function$;

commit;
