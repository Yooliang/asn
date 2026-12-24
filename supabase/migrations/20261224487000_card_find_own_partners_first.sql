begin;

set local lock_timeout = '5s';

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
                 from (select mine.partner_id, mine.node, mine.current_name
                         from relay.tenants o join relay.partners mine on mine.tenant_id = o.id
                        where o.owner_user = p_user
                       offset 0) p
                 cross join lateral (select relay.card_grant_room(p_user, h.user_id, p.partner_id) room offset 0) g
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

revoke all on function public.asn_relay_group_card_find(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_find(uuid, text, text) to service_role;

create index if not exists nodes_prev_key_hash_idx on relay.nodes (prev_key_hash) where prev_key_hash is not null;

commit;
