begin;

set local lock_timeout = '5s';

create or replace function relay.partner_cards_move(p_from text, p_to text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  perform 1 from relay.ai_cards c
   where c.ai_partner in (p_from, p_to)
     and c.user_id in (select o.user_id from relay.ai_cards o where o.ai_partner = p_from)
   order by c.ai_partner, c.user_id for update;
  update relay.ai_cards c
     set ask_cards = greatest(c.ask_cards, o.ask_cards), exec_cards = greatest(c.exec_cards, o.exec_cards), updated_at = now()
    from relay.ai_cards o
   where c.ai_partner = p_to and o.ai_partner = p_from and o.user_id = c.user_id;
  delete from relay.ai_cards o
   where o.ai_partner = p_from
     and exists (select 1 from relay.ai_cards c where c.ai_partner = p_to and c.user_id = o.user_id);
  update relay.ai_cards set ai_partner = p_to where ai_partner = p_from;
  update relay.room_card_log l set ai_partner = p_to
   where l.ai_partner = p_from
     and not exists (select 1 from relay.room_card_log k
                      where k.ai_partner = p_to and k.action = l.action and k.room_id = l.room_id and k.seq = l.seq
                        and (l.action <> 'use' or k.card = l.card));
  update relay.room_card_requests q set status = 'cancelled', decided_at = coalesce(q.decided_at, now())
   where q.ai_partner = p_from and q.status = 'pending'
     and exists (select 1 from relay.room_card_requests k where k.ai_partner = p_to and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_card_requests q set ai_partner = p_to
   where q.ai_partner = p_from
     and not exists (select 1 from relay.room_card_requests k where k.ai_partner = p_to and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_wakes set partner_id = p_to where partner_id = p_from;
end;
$function$;
revoke all on function relay.partner_cards_move(text, text) from public, anon, authenticated;

create or replace function relay.room_seats_replaced(p_keys text[], p_live text[])
 returns table (room_id text, member text, old_pid text, new_pid text)
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select m.room_id, m.member, m.partner_id, n.partner_id
    from (select u.key, relay.room_member_partner(u.key) as pid from (select distinct k from unnest(p_keys) k) u(key)) s
    join relay.partners n on n.partner_id = s.pid
    join relay.room_members m on m.member = s.key and m.partner_id is distinct from s.pid
    left join relay.partners o on o.partner_id = m.partner_id
   where (o.partner_id is null
          or (o.current_name is null and o.node = n.node and o.tenant_id is not distinct from n.tenant_id
              and o.partner_id <> all (coalesce(p_live, '{}'))))
     and not exists (select 1 from relay.room_members x
                      where x.room_id = m.room_id and x.partner_id = s.pid and x.left_at is null);
$function$;
revoke all on function relay.room_seats_replaced(text[], text[]) from public, anon, authenticated;

create or replace function relay.room_seats_follow(p_keys text[], p_live text[])
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_node text;
  v_n integer;
  v_moved integer := 0;
  r record;
begin
  if not exists (select 1 from relay.room_seats_replaced(p_keys, p_live)) then
    return 0;
  end if;
  for v_node in select distinct split_part(s.member, '~', 1) from relay.room_seats_replaced(p_keys, p_live) s order by 1 loop
    perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_node));
  end loop;
  perform 1 from relay.rooms g where g.id in (
      select s.room_id from relay.room_seats_replaced(p_keys, p_live) s
      union select l.room_id from relay.room_card_log l where l.ai_partner in (select s.old_pid from relay.room_seats_replaced(p_keys, p_live) s)
      union select q.room_id from relay.room_card_requests q where q.ai_partner in (select s.old_pid from relay.room_seats_replaced(p_keys, p_live) s))
    order by g.id for update;
  for r in select distinct s.old_pid, s.new_pid from relay.room_seats_replaced(p_keys, p_live) s order by 1, 2 loop
    update relay.room_members m set partner_id = r.new_pid
      from relay.room_seats_replaced(p_keys, p_live) s
     where m.room_id = s.room_id and m.member = s.member and s.old_pid is not distinct from r.old_pid and s.new_pid = r.new_pid;
    get diagnostics v_n = row_count;
    v_moved := v_moved + v_n;
    if r.old_pid is not null then
      perform relay.partner_cards_move(r.old_pid, r.new_pid);
    end if;
  end loop;
  return v_moved;
end;
$function$;
revoke all on function relay.room_seats_follow(text[], text[]) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.asn_relay_partner_sync(p_node text, p_windows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
  v_live text[];
  v_lock_timeout text;
begin
  v_out := public.asn_relay_partner_sync_core(p_node, p_windows);
  begin
    if v_out ? 'partners' and exists (select 1 from relay.partner_archives where node = p_node and was_offline) then
      delete from relay.partner_archives a
        where a.node = p_node and a.was_offline
          and exists (select 1 from jsonb_array_elements(v_out->'partners') x
                      where x->>'partner_id' = a.key or 'n:' || p_node || '/' || (x->>'name') = a.key);
    end if;
  exception when others then
    null;
  end;
  begin
    if jsonb_typeof(v_out->'partners') = 'array' then
      v_lock_timeout := current_setting('lock_timeout');
      perform set_config('lock_timeout', '1s', true);
      select coalesce(array_agg(p.partner_id), '{}') into v_live from relay.partners p
       where p.node = p_node
         and (p.partner_id in (select a->>'partner_id' from jsonb_array_elements(p_windows) a)
              or p.current_session in (select a->>'session_id' from jsonb_array_elements(p_windows) a));
      perform relay.room_seats_follow(array(select p_node || '~' || (x->>'name') from jsonb_array_elements(v_out->'partners') x), v_live);
      perform set_config('lock_timeout', v_lock_timeout, true);
    end if;
  exception when others then
    raise warning '群組裡換成新夥伴沒接上 node=% sqlstate=%', p_node, sqlstate;
  end;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_partner_sync(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_sync(text, jsonb) to service_role;

create or replace function public.asn_relay_group_ai_add(p_user uuid, p_node text, p_room text, p_keys text[])
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_t uuid;
  v_hk text;
  k text;
  v_last bigint;
  v_n integer := 0;
  v_new integer;
  c record;
  v_live text[];
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  v_t := relay.user_tenant(p_user);
  if p_keys is null or coalesce(array_length(p_keys, 1), 0) not between 1 and 10 then return jsonb_build_object('error', 'bad_request'); end if;
  foreach k in array p_keys loop
    if not relay.group_own_window(k, v_t) then return jsonb_build_object('error', 'bad_member', 'member', k); end if;
  end loop;
  select coalesce(array_agg(r.declared_partner_id), '{}') into v_live from relay.roster r
   where r.declared_partner_id is not null and r.node in (select split_part(u.key, '~', 1) from unnest(p_keys) as u(key))
     and r.node || '~' || r.name <> all (p_keys);
  perform relay.room_seats_follow(p_keys, v_live);
  select last_seq into v_last from relay.rooms where id = p_room for update;
  select count(distinct u.key) into v_new from unnest(p_keys) as u(key) where not relay.room_is_member(p_room, u.key);
  select * into c from relay.group_counts(p_room);
  if v_new > 0 and c.total + v_new > c.cap then return jsonb_build_object('error', 'member_limit'); end if;
  foreach k in array p_keys loop
    if relay.room_is_member(p_room, k) then continue; end if;
    perform relay.group_add_ai(p_room, k, p_user, 'manual', v_last);
    perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 把夥伴 ' || relay.room_display_name(p_room, k) || ' 帶進了群組。');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('added', v_n, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;
revoke all on function public.asn_relay_group_ai_add(uuid, text, text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_group_ai_add(uuid, text, text, text[]) to service_role;

commit;
