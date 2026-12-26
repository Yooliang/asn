begin;

create or replace function public.asn_relay_quota_state(p_vendor text, p_plan text, p_windows jsonb, p_now timestamptz)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  with raw as (
    select t.i,
           case when jsonb_typeof(t.e->'name') = 'string' then t.e->>'name' end as name,
           case when jsonb_typeof(t.e->'left_pct') = 'number' then (t.e->>'left_pct')::numeric end as pct,
           case when t.e->>'read_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' then (t.e->>'read_at')::timestamptz end as read_at,
           case when t.e->>'resets_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' then (t.e->>'resets_at')::timestamptz end as reset_at,
           coalesce(t.e->>'read_node', '') as node
      from jsonb_array_elements(case when jsonb_typeof(p_windows) = 'array' then p_windows else '[]'::jsonb end) with ordinality t(e, i)
  ), wins as (
    select r.i, r.name, round(r.pct) as pct, r.read_at, r.reset_at, r.node,
           p_now - r.read_at > case when r.name in ('five_hour', 'w300') then interval '30 minutes' else interval '6 hours' end as old,
           r.name in ('five_hour', 'weekly', 'w300', 'w10080') as main,
           case r.name when 'five_hour' then 0 when 'weekly' then 1 else 2 end as kind,
           coalesce(substring(r.name from '^w([0-9]{1,6})$')::int, 0) as mins
      from raw r
     where r.name is not null and r.pct between 0 and 100 and r.read_at is not null
  ), kept as (
    select w.* from wins w
     where not (p_vendor = 'claude' and w.name = 'five_hour'
       and (coalesce(p_plan, '') ~* 'ultra'
         or exists (select 1 from wins o where o.name = 'weekly' and o.node = w.node and o.read_at - w.read_at > interval '1 hour')))
  ), line as (
    select k.* from kept k where k.main
    union all
    (select k.* from kept k where not exists (select 1 from kept m where m.main) order by k.kind, k.mins, k.i limit 1)
  ), live as (
    select l.* from line l where l.reset_at is null or l.reset_at > p_now
  ), gone as (
    select k.* from kept k where k.pct = 0 and k.reset_at > p_now order by k.reset_at desc, k.kind, k.mins, k.i limit 1
  )
  select case
    when exists (select 1 from gone) then (
      select jsonb_build_object('state', case when g.old then 'stale' else 'exhausted' end, 'window', g.name,
        'resets_at', to_char(g.reset_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'read_at', to_char(g.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) from gone g)
    when not exists (select 1 from live) or exists (select 1 from kept k where k.pct = 0 and k.reset_at is null) then
      jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null)
    else (
      select jsonb_build_object('state', case when bool_or(l.old) then 'stale' else 'ok' end, 'window', null, 'resets_at', null,
        'read_at', to_char(min(l.read_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) from live l)
  end;
$function$;

create or replace function relay.partner_account(p_partner text)
 returns table(user_id uuid, vendor text, account text)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_node text;
  v_engine text;
  v_session text;
  v_user uuid;
  v_custom boolean;
  v_hits text[];
  v_claims text[];
  v_fresh boolean;
  v_read_here text[];
  v_lone text[];
begin
  select p.node, coalesce(p.engine, 'claude'), p.current_session into v_node, v_engine, v_session
    from relay.partners p where p.partner_id = p_partner;
  if v_node is null or v_engine not in ('claude', 'codex', 'grok', 'gemini', 'minimax', 'muse') then
    return;
  end if;
  select n.owner_user into v_user from relay.nodes n where n.id = v_node and n.status = 'active';
  if v_user is null then
    return;
  end if;
  if v_engine = 'claude' then
    select s.usage_custom_config into v_custom from relay.partner_sessions s where s.partner_id = p_partner and s.session_id = v_session;
    if v_custom is true then
      return;
    end if;
  end if;
  if v_engine in ('gemini', 'minimax', 'muse') then
    with shown as (
      select u.account, u.seen_node, u.windows, coalesce(n.list, '[]'::jsonb) as nodes
        from relay.asn_user_accounts u
        left join lateral (
          select jsonb_agg(e) as list from jsonb_array_elements(u.nodes) e where public.asn_user_owns_node(v_user, e->>'node')) n on true
       where u.user_id = v_user and u.vendor = v_engine and u.seen_at > now() - interval '30 days'
         and (u.reporters is null or exists (select 1 from unnest(u.reporters) r(node) where public.asn_user_owns_node(v_user, r.node)))
    ), used as (
      select s.account, e->>'node' as node,
             case when e->>'reported_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
                  then (e->>'reported_at')::timestamptz > now() - interval '15 minutes' else false end as fresh
        from shown s cross join lateral jsonb_array_elements(s.nodes) e
       where coalesce(e->'current' = 'true'::jsonb, false)
    )
    select (select coalesce(array_agg(distinct c.account), '{}') from used c where c.node = v_node),
           (select coalesce(bool_and(c.fresh), true) from used c where c.node = v_node),
           (select coalesce(array_agg(s.account), '{}') from shown s
             where v_engine = 'gemini' and s.nodes = '[]'::jsonb
               and (s.seen_node = v_node or s.windows @> jsonb_build_array(jsonb_build_object('read_node', v_node)))),
           (select case when count(*) = 1 and not exists (select 1 from used) then array_agg(s.account) else '{}' end from shown s)
      into v_claims, v_fresh, v_read_here, v_lone;
    if not v_fresh then
      return;
    end if;
    v_hits := case when cardinality(v_claims) > 0 then v_claims when cardinality(v_read_here) > 0 then v_read_here else v_lone end;
  else
    select coalesce(array_agg(distinct e->>'email'), '{}') into v_hits
      from relay.asn_accounts a
      cross join lateral jsonb_array_elements(a.accounts) e
     where a.node = v_node and a.updated_at > now() - interval '15 minutes'
       and e->>'vendor' = v_engine and coalesce(e->'current' = 'true'::jsonb, false)
       and coalesce(e->>'email', '') <> '';
  end if;
  if cardinality(v_hits) <> 1 then
    return;
  end if;
  return query select u.user_id, u.vendor, u.account from relay.asn_user_accounts u
    where u.user_id = v_user and u.vendor = v_engine and u.account = v_hits[1] and u.seen_at > now() - interval '30 days'
      and (u.reporters is null or exists (select 1 from unnest(u.reporters) r(node) where public.asn_user_owns_node(v_user, r.node)));
end;
$function$;

create or replace function public.asn_relay_partner_quota(p_partner text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(
    (select public.asn_relay_quota_state(u.vendor, u.plan, u.windows, now())
       from relay.partner_account(p_partner) a
       join relay.asn_user_accounts u on u.user_id = a.user_id and u.vendor = a.vendor and u.account = a.account),
    jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null));
$function$;

drop function public.asn_relay_quota_state(jsonb, timestamptz);

revoke all on function public.asn_relay_quota_state(text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function relay.partner_account(text) from public, anon, authenticated;
revoke all on function public.asn_relay_partner_quota(text) from public, anon, authenticated;
grant execute on function public.asn_relay_quota_state(text, text, jsonb, timestamptz) to service_role;
grant execute on function public.asn_relay_partner_quota(text) to service_role;

commit;
