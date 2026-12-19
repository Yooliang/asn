begin;

create or replace function public.asn_relay_quota_state(p_windows jsonb, p_now timestamptz)
 returns jsonb
 language plpgsql
 immutable
 set search_path to ''
as $function$
declare
  w jsonb;
  v_name text;
  v_pct numeric;
  v_read timestamptz;
  v_reset timestamptz;
  v_limit interval;
  v_live int := 0;
  v_blind boolean := false;
  v_stale boolean := false;
  v_oldest timestamptz;
  v_out_name text;
  v_out_reset timestamptz;
  v_out_read timestamptz;
  v_out_stale boolean := false;
  v_iso constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$';
begin
  if p_windows is null or jsonb_typeof(p_windows) <> 'array' then
    return jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  end if;
  for w in select e from jsonb_array_elements(p_windows) e loop
    continue when jsonb_typeof(w) <> 'object' or jsonb_typeof(w->'name') is distinct from 'string' or jsonb_typeof(w->'left_pct') is distinct from 'number';
    continue when coalesce(w->>'read_at', '') !~ v_iso;
    v_name := w->>'name';
    v_pct := (w->>'left_pct')::numeric;
    v_read := (w->>'read_at')::timestamptz;
    v_reset := null;
    if jsonb_typeof(w->'resets_at') = 'string' then
      continue when w->>'resets_at' !~ v_iso;
      v_reset := (w->>'resets_at')::timestamptz;
    end if;
    if v_pct = 0 and v_reset is null then
      v_blind := true;
      continue;
    end if;
    continue when v_reset is not null and v_reset <= p_now;
    v_limit := case when v_name = 'five_hour' then interval '30 minutes' else interval '6 hours' end;
    v_live := v_live + 1;
    if p_now - v_read > v_limit then
      v_stale := true;
    end if;
    if v_oldest is null or v_read < v_oldest then
      v_oldest := v_read;
    end if;
    if v_pct = 0 and (v_out_reset is null or v_reset > v_out_reset) then
      v_out_name := v_name;
      v_out_reset := v_reset;
      v_out_read := v_read;
      v_out_stale := p_now - v_read > v_limit;
    end if;
  end loop;
  if v_out_reset is not null then
    return jsonb_build_object('state', case when v_out_stale then 'stale' else 'exhausted' end, 'window', v_out_name,
      'resets_at', to_char(v_out_reset at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'read_at', to_char(v_out_read at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  end if;
  if v_blind or v_live = 0 then
    return jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  end if;
  return jsonb_build_object('state', case when v_stale then 'stale' else 'ok' end, 'window', null, 'resets_at', null,
    'read_at', to_char(v_oldest at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
end;
$function$;

create or replace function public.asn_relay_partner_quota(p_partner text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_none constant jsonb := jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  v_node text;
  v_engine text;
  v_session text;
  v_user uuid;
  v_custom boolean;
  v_emails text[];
  v_windows jsonb;
begin
  if p_partner is null then
    return v_none;
  end if;
  select p.node, coalesce(p.engine, 'claude'), p.current_session into v_node, v_engine, v_session
    from relay.partners p where p.partner_id = p_partner;
  if v_node is null or v_engine not in ('claude', 'codex', 'grok', 'gemini', 'minimax', 'muse') then
    return v_none;
  end if;
  select owner_user into v_user from relay.nodes where id = v_node and status = 'active';
  if v_user is null then
    return v_none;
  end if;
  if v_engine = 'claude' then
    select s.usage_custom_config into v_custom from relay.partner_sessions s where s.partner_id = p_partner and s.session_id = v_session;
    if v_custom is true then
      return v_none;
    end if;
  end if;
  if v_engine in ('gemini', 'minimax', 'muse') then
    select coalesce(array_agg(u.account), '{}') into v_emails
      from relay.asn_user_accounts u
      cross join lateral jsonb_array_elements(u.nodes) e
     where u.user_id = v_user and u.vendor = v_engine and e->>'node' = v_node
       and coalesce(e->'current' = 'true'::jsonb, false)
       and e->>'reported_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
       and (e->>'reported_at')::timestamptz > now() - interval '15 minutes';
  else
    select coalesce(array_agg(e->>'email'), '{}') into v_emails
      from relay.asn_accounts a
      cross join lateral jsonb_array_elements(a.accounts) e
     where a.node = v_node and a.updated_at > now() - interval '15 minutes'
       and e->>'vendor' = v_engine and coalesce(e->'current' = 'true'::jsonb, false)
       and coalesce(e->>'email', '') <> '';
  end if;
  if coalesce(array_length(v_emails, 1), 0) <> 1 then
    return v_none;
  end if;
  select u.windows into v_windows from relay.asn_user_accounts u
   where u.user_id = v_user and u.vendor = v_engine and u.account = v_emails[1];
  return public.asn_relay_quota_state(v_windows, now());
end;
$function$;

create or replace function public.asn_relay_partner_quota_for(p_from_node text, p_partner text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_none constant jsonb := jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  v_node text;
  v_user uuid;
begin
  if p_from_node is null or p_partner is null then
    return v_none;
  end if;
  select p.node into v_node from relay.partners p where p.partner_id = p_partner;
  if v_node is null then
    return v_none;
  end if;
  select owner_user into v_user from relay.nodes where id = v_node and status = 'active';
  if v_user is null or not public.asn_user_owns_node(v_user, v_node) or not public.asn_user_owns_node(v_user, p_from_node) then
    return v_none;
  end if;
  return public.asn_relay_partner_quota(p_partner);
end;
$function$;

revoke all on function public.asn_relay_quota_state(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.asn_relay_partner_quota(text) from public, anon, authenticated;
revoke all on function public.asn_relay_partner_quota_for(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_quota_state(jsonb, timestamptz) to service_role;
grant execute on function public.asn_relay_partner_quota(text) to service_role;
grant execute on function public.asn_relay_partner_quota_for(text, text) to service_role;

commit;
