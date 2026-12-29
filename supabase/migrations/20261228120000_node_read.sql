begin;

set local lock_timeout = '5s';

create or replace function relay.node_seats(p_node text, p_room text, p_user uuid)
 returns table (id text, agent text, person boolean, visible_from_seq bigint)
 language sql stable security definer set search_path to ''
as $function$
  select m.identity,
         case left(m.identity, 2)
           when 'p:' then (select p.current_name from relay.partners p where p.partner_id = substr(m.identity, 3) and p.node = p_node)
           when 'n:' then nullif(substr(m.identity, char_length('n:' || p_node) + 2), '') end,
         m.identity like 'u:%', m.visible_from_seq
    from relay.rooms r join relay.room_members m on m.room_id = r.id
   where r.id = p_room and r.kind = 'pair' and r.archived_at is null and r.tenant_id = relay.node_tenant(p_node)
     and m.left_at is null and relay.dm_identity_has_node(m.identity, p_node)
     and (m.identity not like 'u:%' or m.identity = 'u:' || p_user::text)
  union all
  select case when m.member like '~u:%' then substr(m.member, 2)
              else coalesce('p:' || coalesce(m.partner_id, relay.room_member_partner(m.member)), 'n:' || regexp_replace(m.member, '~', '/')) end,
         case when m.member like '~u:%' then null else nullif(substr(m.member, char_length(p_node) + 2), '') end,
         m.member like '~u:%', m.visible_from_seq
    from relay.rooms r join relay.room_members m on m.room_id = r.id
   where r.id = p_room and r.kind = 'group' and r.archived_at is null and m.left_at is null
     and relay.room_member_is_mine(m.member, p_node, false, p_user, r.tenant_id, relay.node_tenant(p_node))
$function$;

create or replace function public.asn_relay_node_read(p_node text, p_signed_user uuid, p_room text, p_since bigint, p_limit integer) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_user uuid := relay.signed_user(p_node, p_signed_user);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_kind text;
  v_last bigint;
  v_low bigint;
  v_top bigint;
  v_found integer;
  v_views jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_got jsonb;
  s record;
begin
  if not relay.dm_rooms_on_node(p_node) then
    return jsonb_build_object('error', 'dm_rooms_off');
  end if;
  if p_since is null or p_since < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select min(k.visible_from_seq) into v_low from relay.node_seats(p_node, p_room, v_user) k;
  if v_low is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  select r.kind, r.last_seq into v_kind, v_last from relay.rooms r where r.id = p_room;
  select count(*), max(t.seq) into v_found, v_top
    from (select m.seq from relay.room_messages m
           where m.room_id = p_room and m.seq > greatest(p_since, v_low) and m.seq <= v_last
           order by m.seq limit v_limit) t;
  if v_found < v_limit then
    v_top := v_last;
  end if;
  for s in select * from relay.node_seats(p_node, p_room, v_user) k order by k.id collate "C" loop
    if v_kind = 'pair' then
      v_got := public.asn_relay_pair_read(p_node, s.agent, case when s.person then v_user end, p_room, p_since, v_limit, false, false, false);
      if not v_got ? 'error' and v_got->>'key' is distinct from s.id then
        v_got := jsonb_build_object('error', 'not_member');
      end if;
    else
      v_got := public.asn_relay_group_read(p_node, s.agent, p_room, p_since, v_limit, false, false, false, case when s.person then v_user end);
    end if;
    if v_got ? 'error' then
      v_skipped := v_skipped || jsonb_build_object('id', s.id, 'error', v_got->'error');
      continue;
    end if;
    v_views := v_views || (jsonb_strip_nulls(jsonb_build_object('id', s.id, 'agent', s.agent, 'key', v_got->'key', 'visible_from_seq', s.visible_from_seq,
        'read_seq', (select m.read_seq from relay.room_members m where m.room_id = p_room and (m.identity = v_got->>'key' or m.member = v_got->>'key')),
        'cursor', v_got->'cursor'))
      || jsonb_build_object('messages', (select coalesce(jsonb_agg(case when v_kind = 'pair' and x.v->'for_me' = 'true'::jsonb
               then x.v || jsonb_build_object('letter', relay.pair_letter(m, s.id, p_node, s.agent) - array['id', 'to_node', 'body', 'created_at', 'expects_reply', 'fanout_id', 'voice', 'room', 'seq'])
               else x.v end order by x.i), '[]'::jsonb)
             from jsonb_array_elements(v_got->'messages') with ordinality x(v, i)
             join relay.room_messages m on m.room_id = p_room and m.seq = (x.v->>'seq')::bigint
            where m.seq <= v_top)));
  end loop;
  if v_views = '[]'::jsonb then
    return jsonb_build_object('error', 'not_member');
  end if;
  return jsonb_build_object('kind', v_kind, 'room', p_room, 'last_seq', v_last, 'full', v_top < v_last, 'views', v_views)
    || case when v_skipped = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('skipped', v_skipped) end;
end;
$function$;

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('relay.pair_list(text, uuid)'::regprocedure), E'\r', '');
  v_before constant text := E'\'read_seq\', m.read_seq,';
  v_add constant text := E' \'visible_from_seq\', m.visible_from_seq,';
begin
  if position(v_add in v_def) = 0 then
    if (char_length(v_def) - char_length(replace(v_def, v_before, ''))) <> char_length(v_before) then
      raise exception '兩人對話列表的內容和預期不同，「從哪一號開始看得到」那一欄接不上去';
    end if;
    execute replace(v_def, v_before, v_before || v_add);
  end if;
end
$patch$;

revoke all on function relay.node_seats(text, text, uuid) from public, anon, authenticated;
grant execute on function relay.node_seats(text, text, uuid) to service_role;
revoke all on function public.asn_relay_node_read(text, uuid, text, bigint, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_node_read(text, uuid, text, bigint, integer) to service_role;

commit;
