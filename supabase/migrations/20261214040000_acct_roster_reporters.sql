begin;

alter table relay.asn_user_accounts add column if not exists reporters text[];

create or replace function public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb, p_complete boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_now timestamptz := now();
  v_row jsonb;
  v_vendor text;
  v_email text;
  v_plan text;
  v_new jsonb;
  v_merged jsonb;
  v_w jsonb;
  v_o jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_count int := 0;
  v_gemini text[] := '{}';
  v_reason text;
  v_kept jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
  v_seen text[] := '{}';
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_user from relay.nodes where id = p_node and status = 'active';
  if v_user is null or not public.asn_user_owns_node(v_user, p_node) then
    return jsonb_build_object('error', 'not_claimed');
  end if;
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok', 'gemini', 'minimax', 'muse'], false);
    if v_reason is null then
      v_kept := v_kept || jsonb_build_array(v_row);
    elsif jsonb_array_length(v_dropped) < 20 then
      v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  if jsonb_array_length(v_kept) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'skipped', '[]'::jsonb) || v_extra;
  end if;
  p_accounts := v_kept;
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by e->>'vendor', lower(e->>'email'), i loop
    v_vendor := v_row->>'vendor';
    v_email := v_row->>'email';
    v_plan := btrim(coalesce(v_row->>'plan', ''));
    v_new := case
      when v_row ? 'windows' then public.asn_relay_acct_windows_clean(v_vendor, v_row->'windows', p_node, v_now)
      else '[]'::jsonb end;
    if v_vendor = 'claude' and v_new = '[]'::jsonb then
      v_new := public.asn_relay_acct_legacy_windows(v_row, p_node);
      select coalesce(jsonb_agg(jsonb_set(e, '{read_at}', to_jsonb(to_char(least((e->>'read_at')::timestamptz, v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) order by i), '[]'::jsonb)
        into v_new from jsonb_array_elements(v_new) with ordinality t(e, i);
    end if;
    insert into relay.asn_user_accounts (user_id, vendor, account, plan, seen_node)
      values (v_user, v_vendor, v_email, v_plan, p_node)
      on conflict (user_id, vendor, account) do nothing;
    select windows into v_merged from relay.asn_user_accounts
      where user_id = v_user and vendor = v_vendor and account = v_email for update;
    for v_w in select e from jsonb_array_elements(v_new) with ordinality t(e, i) order by i loop
      select e into v_o from jsonb_array_elements(v_merged) e where e->>'name' = v_w->>'name' limit 1;
      if v_o is null then
        v_merged := v_merged || jsonb_build_array(v_w);
      elsif (v_w->>'read_at') < coalesce(public.asn_relay_acct_iso(v_o->'read_at'), '') then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('vendor', v_vendor, 'window', v_w->>'name', 'reason', 'older_read'));
      else
        select jsonb_agg(case when e->>'name' = v_w->>'name' then v_w else e end order by i) into v_merged
          from jsonb_array_elements(v_merged) with ordinality t(e, i);
      end if;
    end loop;
    if v_vendor = 'claude' and v_row ? 'windows' and v_new <> '[]'::jsonb
       and not (v_row ?| array['five_hour_pct', 'weekly_pct', 'reset_at', 'at', 'five_reset_at', 'week_reset_at']) then
      select coalesce(jsonb_agg(e order by i), '[]'::jsonb) into v_merged
        from jsonb_array_elements(v_merged) with ordinality t(e, i)
        where exists (select 1 from jsonb_array_elements(v_new) n where n->>'name' = e->>'name');
    end if;
    if jsonb_array_length(v_merged) > 4 then
      select jsonb_agg(s.e order by s.i) into v_merged from (
        select e, i from jsonb_array_elements(v_merged) with ordinality t(e, i) order by e->>'read_at' desc, i limit 4) s;
    end if;
    update relay.asn_user_accounts
      set windows = v_merged, plan = case when v_plan <> '' then v_plan else plan end,
          seen_at = v_now, seen_node = p_node, updated_at = v_now,
          reporters = (select array_agg(distinct x order by x) from unnest(coalesce(reporters, '{}'::text[]) || p_node) x)
      where user_id = v_user and vendor = v_vendor and account = v_email;
    if v_vendor in ('gemini', 'minimax', 'muse') then
      v_gemini := v_gemini || (v_vendor || chr(10) || v_email);
      update relay.asn_user_accounts
        set nodes = (select coalesce(jsonb_agg(x.e order by x.k), '[]'::jsonb) from (
            select e, k from (
              select (jsonb_build_object('node', p_node, 'current', coalesce(v_row->'current' = 'true'::jsonb, false),
                       'reported_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
                     || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
                     || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end) e, 0::bigint k
              union all
              select e, k from jsonb_array_elements(nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node
            ) a order by k limit 20) x)
        where user_id = v_user and vendor = v_vendor and account = v_email;
    end if;
    v_seen := v_seen || (v_vendor || chr(10) || v_email);
    v_count := v_count + 1;
  end loop;
  update relay.asn_user_accounts u
    set nodes = (select coalesce(jsonb_agg(e order by k), '[]'::jsonb) from jsonb_array_elements(u.nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node)
    where u.user_id = v_user and u.vendor in ('gemini', 'minimax', 'muse') and not ((u.vendor || chr(10) || u.account) = any(v_gemini))
      and exists (select 1 from jsonb_array_elements(u.nodes) e where e->>'node' = p_node);
  if p_complete is true and jsonb_array_length(v_dropped) = 0 then
    update relay.asn_user_accounts u
      set reporters = array_remove(u.reporters, p_node)
      where u.user_id = v_user and p_node = any(u.reporters)
        and not ((u.vendor || chr(10) || u.account) = any(v_seen));
  end if;
  delete from relay.asn_user_accounts d
    using (select vendor, account from relay.asn_user_accounts where user_id = v_user
             order by seen_at desc, updated_at desc, created_at desc offset 100) x
    where d.user_id = v_user and d.vendor = x.vendor and d.account = x.account;
  return jsonb_build_object('ok', true, 'count', v_count, 'skipped', v_skipped) || v_extra;
end;
$function$;


create or replace function public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_acct_roster_report(p_node, p_accounts, false);
$function$;

create or replace function public.asn_relay_acct_roster(p_actor text, p_signed_user uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  return jsonb_build_object(
    'now', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
          'vendor', u.vendor, 'account', u.account, 'plan', u.plan, 'windows', u.windows,
          'seen_at', to_char(u.seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'seen_node', u.seen_node, 'shared', u.share_hash is not null,
          'nodes', case when u.vendor in ('gemini', 'minimax', 'muse') then coalesce((
            select jsonb_agg(jsonb_build_object(
                'node', e->>'node', 'current', coalesce(e->'current' = 'true'::jsonb, false), 'reported_at', e->>'reported_at',
                'login_failed', coalesce(e->'login_failed' = 'true'::jsonb, false), 'login_incomplete', coalesce(e->'login_incomplete' = 'true'::jsonb, false),
                'sub_state', coalesce(e->>'sub_state', 'unknown')) order by e->>'node')
              from jsonb_array_elements(u.nodes) e
              join relay.nodes n on n.id = e->>'node'
              where n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)), '[]'::jsonb)
          else coalesce((
            select jsonb_agg(jsonb_build_object(
                'node', a.node, 'current', coalesce((e->>'current')::boolean, false),
                'reported_at', to_char(a.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                'login_failed', coalesce(e->'login_failed' = 'true'::jsonb, false), 'login_incomplete', coalesce(e->'login_incomplete' = 'true'::jsonb, false),
                'sub_state', coalesce(e->>'sub_state', 'unknown'))
                || case when u.vendor = 'claude' and e->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')
                     then jsonb_build_object('quota_fail', e->>'quota_fail')
                       || case when jsonb_typeof(e->'quota_ok_at') = 'string' then jsonb_build_object('quota_ok_at', e->>'quota_ok_at') else '{}'::jsonb end
                     else '{}'::jsonb end order by a.node)
              from relay.asn_accounts a
              join relay.nodes n on n.id = a.node
              cross join lateral jsonb_array_elements(a.accounts) e
              where n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)
                and e->>'vendor' = u.vendor and e->>'email' = u.account), '[]'::jsonb) end)
        order by u.vendor, u.account)
        from relay.asn_user_accounts u
        where u.user_id = p_signed_user and u.seen_at > now() - interval '30 days'
          and (u.reporters is null or exists (
            select 1 from unnest(u.reporters) r(node)
              join relay.nodes n on n.id = r.node
              where n.status = 'active' and n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)))), '[]'::jsonb));
end;
$function$;


revoke all on function public.asn_relay_acct_roster_report(text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_roster_report(text, jsonb, boolean) to service_role;
revoke all on function public.asn_relay_acct_roster_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_roster_report(text, jsonb) to service_role;
revoke all on function public.asn_relay_acct_roster(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_roster(text, uuid) to service_role;

commit;
