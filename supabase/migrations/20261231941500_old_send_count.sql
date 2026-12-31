begin;

set local lock_timeout = '5s';

create table if not exists relay.old_send_daily (
  day date not null,
  node text not null,
  sender text not null default '',
  version text not null default '',
  route text not null check (route in ('room', 'flag_off', 'no_window', 'same', 'unsigned', 'other')),
  n integer not null default 0 check (n >= 0),
  primary key (day, node, sender, version, route)
);
alter table relay.old_send_daily enable row level security;
revoke all on relay.old_send_daily from public, anon, authenticated;

create or replace function relay.old_send_route(p_node text, p_msg_id uuid) returns jsonb
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_room text;
  v_m record;
  v_me text;
  v_peer text;
begin
  select q.from_identity into v_room
    from relay.dm_legacy_ids l join relay.room_messages q on q.room_id = l.room_id and q.seq = l.seq
   where l.legacy_id = p_msg_id and q.from_node = p_node;
  if found then
    return jsonb_build_object('route', 'room', 'sender', v_room);
  end if;
  select m.from_agent as label, m.to_node as peer_node, m.to_agent as peer_label, m.from_partner_id as partner, m.owner_signed as signed
    into v_m
    from relay.messages m where m.id = p_msg_id and m.from_node = p_node;
  if not found then
    return null;
  end if;
  v_me := relay.dm_identity(p_node, v_m.label, null);
  v_peer := relay.dm_identity(v_m.peer_node, v_m.peer_label, null);
  return jsonb_build_object('sender', coalesce('p:' || v_m.partner, v_me), 'route', case
    when not relay.dm_rooms_on_node(p_node) then 'flag_off'
    when v_me is null or v_peer is null then 'no_window'
    when v_me = v_peer then 'same'
    when v_me like 'u:%' and not v_m.signed then 'unsigned'
    when not relay.dm_seat_known(v_me) or not relay.dm_seat_known(v_peer) then 'no_window'
    else 'other' end);
end;
$function$;

create or replace function public.asn_relay_old_send_count(p_node text, p_msg_id uuid) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_r jsonb := relay.old_send_route(p_node, p_msg_id);
  v_version text := coalesce((select a.version from relay.asn_presence a where a.node = p_node order by a.updated_at desc limit 1), '');
begin
  if v_r is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into relay.old_send_daily as d (day, node, sender, version, route, n)
    values ((now() at time zone 'utc')::date, p_node, coalesce(v_r ->> 'sender', ''), v_version, v_r ->> 'route', 1)
  on conflict (day, node, sender, version, route) do update set n = d.n + 1;
  return jsonb_build_object('route', v_r ->> 'route');
end;
$function$;

create or replace function public.asn_relay_old_send_report(p_days integer default 14) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  with span as (
    select (now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 14), 1), 90) - 1) as since
  ), old as (
    select d.* from relay.old_send_daily d, span where d.day >= span.since
  ), counted as (
    select generate_series(greatest(span.since, (select min(day) from old)), (now() at time zone 'utc')::date, interval '1 day')::date as day
      from span where exists (select 1 from old)
  ), old_days as (
    select c.day, coalesce(sum(o.n), 0)::int as n,
           coalesce(jsonb_object_agg(o.route, o.n) filter (where o.route is not null), '{}'::jsonb) as routes
      from counted c left join (select day, route, sum(n)::int as n from old group by day, route) o on o.day = c.day
     group by c.day
  ), new_days as (
    select (q.at at time zone 'utc')::date as day, count(*)::int as n
      from relay.room_messages q, span
     where q.at >= (span.since::timestamp at time zone 'utc') and not q.is_seed
       and q.from_kind is distinct from 'system' and q.sys_topic is null
     group by 1
  )
  select jsonb_build_object(
    'days', coalesce((select jsonb_agg(jsonb_build_object('day', o.day, 'old', o.n, 'routes', o.routes, 'new', o.fresh,
                        'old_share', case when o.n + o.fresh = 0 then 0 else round(o.n::numeric / (o.n + o.fresh), 4) end) order by o.day)
                        from (select o.*, greatest(coalesce(w.n, 0) - coalesce((o.routes ->> 'room')::int, 0), 0) as fresh
                                from old_days o left join new_days w on w.day = o.day) o), '[]'::jsonb),
    'senders', coalesce((select jsonb_agg(jsonb_build_object('node', s.node, 'sender', s.sender, 'version', s.version, 'n', s.n, 'routes', s.routes, 'last_day', s.last_day)
                           order by s.n desc, s.node, s.sender, s.version)
                           from (select x.node, x.sender, x.version, sum(x.n)::int as n, max(x.last_day) as last_day, jsonb_object_agg(x.route, x.n) as routes
                                   from (select node, sender, version, route, sum(n)::int as n, max(day) as last_day from old group by node, sender, version, route) x
                                  group by x.node, x.sender, x.version) s), '[]'::jsonb))
$function$;

revoke all on function relay.old_send_route(text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_old_send_count(text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_old_send_report(integer) from public, anon, authenticated;
grant execute on function public.asn_relay_old_send_count(text, uuid) to service_role;
grant execute on function public.asn_relay_old_send_report(integer) to service_role;

commit;
