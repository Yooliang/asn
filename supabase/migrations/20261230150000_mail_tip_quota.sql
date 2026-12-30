begin;

create or replace function relay.quota_windows(p_vendor text, p_plan text, p_windows jsonb, p_now timestamptz)
 returns table(i bigint, name text, pct numeric, read_at timestamptz, reset_at timestamptz, old boolean, kind int, mins int, shown boolean)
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
  )
  select k.i, k.name, k.pct, k.read_at, k.reset_at, k.old, k.kind, k.mins,
         k.main or (not bool_or(k.main) over () and row_number() over (order by k.kind, k.mins, k.i) = 1)
    from kept k;
$function$;

create or replace function public.asn_relay_quota_state(p_vendor text, p_plan text, p_windows jsonb, p_now timestamptz)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with kept as (
    select * from relay.quota_windows(p_vendor, p_plan, p_windows, p_now)
  ), live as (
    select k.* from kept k where k.shown and (k.reset_at is null or k.reset_at > p_now)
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

create or replace function relay.quota_tightest(p_vendor text, p_plan text, p_windows jsonb, p_now timestamptz)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_strip_nulls(jsonb_build_object('window', w.name, 'used_pct', 100 - w.pct,
           'resets_at', to_char(w.reset_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
    from relay.quota_windows(p_vendor, p_plan, p_windows, p_now) w
   where w.shown and not w.old and (w.reset_at is null or w.reset_at > p_now)
   order by w.pct, w.kind, w.mins, w.i limit 1;
$function$;

create or replace function relay.partner_quota_tight(p_partner text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select q.j || case when q.j->>'state' = 'ok' then jsonb_strip_nulls(jsonb_build_object('tight',
      (select relay.quota_tightest(u.vendor, u.plan, u.windows, now())
         from relay.partner_account(p_partner) a
         join relay.asn_user_accounts u on u.user_id = a.user_id and u.vendor = a.vendor and u.account = a.account)))
    else '{}'::jsonb end
    from (select public.asn_relay_partner_quota(p_partner) as j) q;
$function$;

create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}'::jsonb)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_vendor text;
  v_state text;
  v_account text;
begin
  if p_partner is null then
    return null;
  end if;
  select case when n.status = 'active' and n.owner_user is not null and public.asn_user_owns_node(n.owner_user, n.id) then n.owner_user end,
         case when n.kind = 'cloud' then case when p.engine = 'muse' then 'muse' else 'cloud' end
              when p.engine is null or p.engine = 'claude' then 'claude'
              when p.engine = 'pi' then 'pi'
              else 'auto' end,
         case when r.name is null then 'offline'
              when r.status in ('busy', 'background') then 'busy'
              when r.status in ('away', 'awaiting', 'waiting', 'waiting_user') then 'waiting'
              when r.status in ('idle', 'online', 'scheduled') then 'idle' end
    into v_owner, v_vendor, v_state
    from relay.partners p join relay.nodes n on n.id = p.node
    left join relay.roster r on r.node = p.node and r.name = p.current_name and relay.roster_live(r.node, r.seen_at)
   where p.partner_id = p_partner;
  if not found then
    return null;
  end if;
  v_account := coalesce((select jsonb_build_array(a.user_id, a.vendor, a.account)::text from relay.partner_account(p_partner) a), '');
  return jsonb_build_object('owner', v_owner, 'vendor', v_vendor, 'account', v_account,
    'side', jsonb_strip_nulls(jsonb_build_object('state', v_state)) || jsonb_build_object('quota', coalesce(p_quotas->v_account, relay.partner_quota_tight(p_partner))));
end;
$function$;

revoke all on function relay.quota_windows(text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function relay.quota_tightest(text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function relay.partner_quota_tight(text) from public, anon, authenticated;
revoke all on function public.asn_relay_quota_state(text, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.asn_relay_quota_state(text, text, jsonb, timestamptz) to service_role;

commit;
