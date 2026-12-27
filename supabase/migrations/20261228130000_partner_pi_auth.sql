begin;

alter table relay.roster add column if not exists pi_auth text;

do $$
declare
  v_fn oid;
  v_def text;
begin
  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_roster';
  v_def := pg_get_functiondef(v_fn);
  if position('pi_auth' in v_def) = 0 then
    if array_length(string_to_array(v_def, 'insert into relay.roster (node, name,'), 1) is distinct from 2 then
      raise exception 'asn_relay_roster：找不到要改的地方，沒有改';
    end if;
    v_def := replace(v_def, 'insert into relay.roster (node, name,', 'insert into relay.roster (pi_auth, node, name,');
    if array_length(string_to_array(v_def, 'select distinct on (a.v->>''name'') p_node,'), 1) is distinct from 2 then
      raise exception 'asn_relay_roster：找不到要改的地方，沒有改';
    end if;
    v_def := replace(v_def, 'select distinct on (a.v->>''name'') p_node,', 'select distinct on (a.v->>''name'') case when a.v->>''pi_auth'' in (''oauth'', ''api_key'') then a.v->>''pi_auth'' end, p_node,');
    execute v_def;
  end if;

  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_list';
  v_def := pg_get_functiondef(v_fn);
  if position('pi_auth' in v_def) = 0 then
    if array_length(string_to_array(v_def, '''model'', r.model, ''hidden'', r.hidden, ''elevated'', r.elevated,'), 1) is distinct from 3 then
      raise exception 'asn_relay_list：找不到要改的地方，沒有改';
    end if;
    v_def := replace(v_def, '''model'', r.model, ''hidden'', r.hidden, ''elevated'', r.elevated,', '''model'', r.model, ''pi_auth'', r.pi_auth, ''hidden'', r.hidden, ''elevated'', r.elevated,');
    execute v_def;
  end if;
end
$$;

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
  v_model text;
  v_pi_auth text;
  v_via_pi boolean;
  v_own_report boolean;
  v_session text;
  v_user uuid;
  v_custom boolean;
  v_hits text[];
  v_claims text[];
  v_fresh boolean;
  v_read_here text[];
  v_lone text[];
begin
  select p.node, coalesce(p.engine, 'claude'), p.current_session, lower(p.model) into v_node, v_engine, v_session, v_model
    from relay.partners p where p.partner_id = p_partner;
  v_via_pi := v_engine = 'pi';
  v_own_report := v_engine = 'muse-code';
  if v_own_report then
    v_engine := 'muse';
  end if;
  if v_via_pi then
    v_engine := case when position('/' in v_model) > 0 then
      case split_part(v_model, '/', 1)
        when 'openai-codex' then 'codex'
        when 'xai' then 'grok'
        when 'minimax' then 'minimax'
        when 'minimax-cn' then 'minimax'
      end end;
  end if;
  if v_via_pi and v_engine = 'grok' then
    select r.pi_auth into v_pi_auth from relay.roster r
     where r.node = v_node and (r.partner_id = p_partner or r.declared_partner_id = p_partner)
     order by r.seen_at desc limit 1;
    if v_pi_auth is distinct from 'oauth' then
      return;
    end if;
  end if;
  if v_node is null or v_engine is null or v_engine not in ('claude', 'codex', 'grok', 'gemini', 'minimax', 'muse') then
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
  if v_via_pi and 1 <> (
    select count(*) from relay.asn_user_accounts u
     where u.user_id = v_user and u.vendor = v_engine and u.seen_at > now() - interval '30 days'
       and (u.reporters is null or exists (select 1 from unnest(u.reporters) r(node) where public.asn_user_owns_node(v_user, r.node)))
  ) then
    return;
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
    if v_own_report and cardinality(v_claims) = 0 then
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

revoke all on function relay.partner_account(text) from public, anon, authenticated;

commit;
