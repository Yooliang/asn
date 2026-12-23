begin;

create or replace function relay.card_grant_room(p_user uuid, p_who uuid, p_pid text)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
  select me.room_id
    from relay.room_members me
    join relay.room_members t on t.room_id = me.room_id and t.member = '~u:' || p_who::text and t.left_at is null
    join relay.room_members a on a.room_id = me.room_id and a.left_at is null and position('~' in a.member) > 1
     and coalesce(a.partner_id, relay.room_member_partner(a.member)) = p_pid
   where me.left_at is null and me.member in ('~u:' || p_user::text, '~owner') and me.member = relay.room_human_member(me.room_id, p_user)
   order by greatest(me.joined_at, t.joined_at, a.joined_at) desc, me.room_id
   limit 1;
$function$;

create or replace function relay.person_name(p_user uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
  select coalesce((select nullif(btrim(t.owner_name), '') from relay.tenants t where t.owner_user = p_user), '帳號擁有者');
$function$;

create or replace function relay.card_member_key(p_node text, p_room text, p_who uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
  select relay.room_ext_key(r.id, '~u:' || p_who::text, relay.node_tenant(p_node), r.tenant_id)
    from relay.rooms r where r.id = p_room;
$function$;

create index if not exists room_card_log_partner_member_idx on relay.room_card_log (ai_partner, member, at);

create or replace function public.asn_relay_group_card_empty_list(p_user uuid, p_node text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  return jsonb_build_object('rows', coalesce((
    select jsonb_agg(jsonb_build_object(
             'member', relay.card_member_key(p_node, g.room, x.user_id), 'name', relay.person_name(x.user_id), 'ai_name', x.ai_name, 'partner_id', x.partner_id,
             'ask', x.ask, 'exec', x.exec, 'empty', x.empty, 'empty_at', x.empty_at, 'room', g.room)
           order by x.empty_at desc nulls last, x.user_id, x.partner_id)
      from (
        select c.user_id, c.ai_partner partner_id, p.current_name ai_name,
               c.ask_cards ask, c.exec_cards exec,
               to_jsonb(array_remove(array[case when c.ask_cards = 0 then 'ask' end, case when c.exec_cards = 0 then 'exec' end], null)) empty,
               (select max(l.at) from relay.room_card_log l
                 where l.ai_partner = c.ai_partner and l.member = '~u:' || c.user_id::text
                   and ((l.card = 'ask' and c.ask_cards = 0) or (l.card = 'exec' and c.exec_cards = 0))) empty_at
          from relay.ai_cards c
          join relay.partners p on p.partner_id = c.ai_partner
          join relay.tenants o on o.id = p.tenant_id and o.owner_user = p_user
         where c.user_id <> p_user and (c.ask_cards = 0 or c.exec_cards = 0)
         order by 7 desc nulls last
         limit 200
      ) x
      cross join lateral (select relay.card_grant_room(p_user, x.user_id, x.partner_id) room) g), '[]'::jsonb));
end;
$function$;

create or replace function public.asn_relay_group_card_find(p_user uuid, p_node text, p_q text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_q text := lower(btrim(coalesce(p_q, '')));
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if char_length(v_q) < 1 or char_length(v_q) > 40 then return jsonb_build_object('error', 'bad_request'); end if;
  return jsonb_build_object('people', coalesce((
    select jsonb_agg(jsonb_build_object(
             'name', h.name,
             'cards', coalesce((
               select jsonb_agg(jsonb_build_object('ai_name', p.current_name, 'partner_id', p.partner_id, 'room', g.room,
                                                   'member', relay.card_member_key(p_node, g.room, h.user_id))
                                || relay.ai_card_left(p.partner_id, p.node, h.user_id) order by p.current_name, p.partner_id)
                 from relay.partners p
                 join relay.tenants o on o.id = p.tenant_id and o.owner_user = p_user
                 cross join lateral (select relay.card_grant_room(p_user, h.user_id, p.partner_id) room) g
                where g.room is not null), '[]'::jsonb))
           order by h.name, h.user_id)
      from (
        select m.user_id, relay.person_name(m.user_id) name
          from (select substr(t.member, 4)::uuid user_id
                  from relay.room_members me
                  join relay.room_members t on t.room_id = me.room_id and t.left_at is null and t.member like '~u:%'
                 where me.left_at is null and me.member in ('~u:' || p_user::text, '~owner')
                   and me.member = relay.room_human_member(me.room_id, p_user)
                   and t.member <> '~u:' || p_user::text
                   and (position(v_q in lower(coalesce((select u.owner_name from relay.tenants u where u.owner_user = substr(t.member, 4)::uuid), ''))) > 0
                        or position(v_q in lower(coalesce(t.display_name, ''))) > 0)
                 group by 1) m
         order by 2, 1
         limit 20
      ) h), '[]'::jsonb));
end;
$function$;

revoke all on function relay.card_grant_room(uuid, uuid, text) from public, anon, authenticated;
revoke all on function relay.person_name(uuid) from public, anon, authenticated;
revoke all on function relay.card_member_key(text, text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_group_card_empty_list(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_empty_list(uuid, text) to service_role;
revoke all on function public.asn_relay_group_card_find(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_find(uuid, text, text) to service_role;

commit;
