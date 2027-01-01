begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_old_send_report(p_days integer default 14) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  with span as (
    select (now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 14), 1), 90) - 1) as since
  ), old as (
    select d.* from relay.old_send_daily d, span where d.day >= span.since
  ), counted as (
    select generate_series(greatest(span.since, (select min(a.day) from relay.old_send_daily a)), (now() at time zone 'utc')::date, interval '1 day')::date as day
      from span where exists (select 1 from relay.old_send_daily)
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

revoke all on function public.asn_relay_old_send_report(integer) from public, anon, authenticated;
grant execute on function public.asn_relay_old_send_report(integer) to service_role;

commit;
