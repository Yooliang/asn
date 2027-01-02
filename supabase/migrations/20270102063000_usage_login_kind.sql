begin;

alter table relay.partner_sessions
  add column if not exists usage_login text;

alter table relay.usage_field_allow drop constraint if exists usage_field_allow_field_check;
alter table relay.usage_field_allow add constraint usage_field_allow_field_check check (field in ('cache_read', 'sub', 'compact', 'compact_limit', 'custom_config', 'login'));
insert into relay.usage_field_allow (engine, field) values ('pi', 'login') on conflict do nothing;

create or replace function relay.partner_usage_json(p_partner text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object(
           'here', c.usage_new + c.usage_out,
           'cache_read', c.usage_cache_read,
           'sub', c.usage_sub,
           'compact', c.usage_compact,
           'before', b.v + coalesce(p.usage_pruned, 0),
           'age_s', greatest(0, floor(extract(epoch from now() - c.usage_at)))::bigint,
           'device', coalesce(nd.name, c.usage_node),
           'total', c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0),
           'first_at', least(f.v, p.usage_pruned_first_at),
           'since_at', p.usage_since_at,
           'since_total', case when p.usage_since_at is null then null
                               else greatest(0, c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0) - coalesce(p.usage_since_base, 0)) end,
           'compact_limit', c.usage_compact_limit,
           'custom_config', c.usage_custom_config,
           'login', c.usage_login)
         - case when coalesce(c.usage_compact_none, false) then array['compact', 'compact_limit'] else array[]::text[] end
         - coalesce((select array_agg(k)
                       from unnest(array['cache_read', 'sub', 'compact', 'compact_limit', 'custom_config', 'login']) as k
                      where exists (select 1 from relay.usage_field_allow a where a.engine = p.engine)
                        and not exists (select 1 from relay.usage_field_allow a where a.engine = p.engine and a.field = k)),
                    array[]::text[])
    from relay.partner_sessions c
    join relay.partners p on p.partner_id = c.partner_id and p.current_session = c.session_id
    left join relay.nodes nd on nd.id = c.usage_node
    cross join lateral (select coalesce(sum(coalesce(o.usage_new, 0) + coalesce(o.usage_out, 0)), 0)::bigint as v
                          from relay.partner_sessions o
                         where o.partner_id = c.partner_id and o.session_id <> c.session_id and o.usage_at is not null) b
    cross join lateral (select min(x.started_at) as v from relay.partner_sessions x
                         where x.partner_id = c.partner_id and x.usage_at is not null) f
   where c.partner_id = p_partner and c.usage_at is not null;
$function$;
revoke all on function relay.partner_usage_json(text) from public, anon, authenticated;

create or replace function public.asn_relay_partner_usage_put(p_node text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_reason text;
  v_reasons jsonb := '[]'::jsonb;
  v_written int := 0;
  v_same int := 0;
  v_new bigint;
  v_out bigint;
  v_cache bigint;
  v_sub bigint;
  v_compact integer;
  v_climit smallint;
  v_custom boolean;
  v_login text;
  v_compact_none boolean;
  v_age numeric;
  v_n int;
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for m in select * from jsonb_array_elements(p_rows) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'session_id'), '') <> 'string' or (m->>'session_id') !~ '^[A-Za-z0-9_-]{8,80}$' then 'bad_session'
      when coalesce(jsonb_typeof(m->'new_tokens'), '') <> 'number' or (m->>'new_tokens')::numeric not between 0 and 1000000000000 then 'bad_new'
      when coalesce(jsonb_typeof(m->'output_tokens'), '') <> 'number' or (m->>'output_tokens')::numeric not between 0 and 1000000000000 then 'bad_output'
      when coalesce(jsonb_typeof(m->'cache_read_tokens'), '') <> 'number' or (m->>'cache_read_tokens')::numeric not between 0 and 1000000000000 then 'bad_cache_read'
      when coalesce(jsonb_typeof(m->'sub_tokens'), '') <> 'number' or (m->>'sub_tokens')::numeric not between 0 and 1000000000000 then 'bad_sub'
      when coalesce(jsonb_typeof(m->'compact'), 'null') not in ('null', 'number') then 'bad_compact'
      when jsonb_typeof(m->'compact') = 'number' and (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'
      when coalesce(jsonb_typeof(m->'age_s'), '') <> 'number' or (m->>'age_s')::numeric not between 0 and 604800 then 'bad_age'
      else null
    end;
    if v_reason is null then
      v_new := floor((m->>'new_tokens')::numeric);
      v_out := floor((m->>'output_tokens')::numeric);
      v_cache := floor((m->>'cache_read_tokens')::numeric);
      v_sub := floor((m->>'sub_tokens')::numeric);
      v_compact := case when jsonb_typeof(m->'compact') = 'number' then floor((m->>'compact')::numeric) end;
      v_custom := case when jsonb_typeof(m->'custom_config') = 'boolean' then (m->'custom_config')::boolean end;
      v_login := case when m->>'login' in ('plan', 'key') then m->>'login' end;
      v_compact_none := coalesce(jsonb_typeof(m->'compact_none') = 'boolean' and (m->'compact_none')::boolean, false);
      v_age := (m->>'age_s')::numeric;
      v_climit := case when coalesce(jsonb_typeof(m->'compact_limit'), '') = 'number' then
                    case when (m->>'compact_limit')::numeric = floor((m->>'compact_limit')::numeric)
                          and (m->>'compact_limit')::numeric between 2 and 10
                         then (m->>'compact_limit')::numeric::smallint end
                  end;
      update relay.partner_sessions s
         set usage_new = v_new, usage_out = v_out, usage_cache_read = v_cache, usage_sub = v_sub,
             usage_compact = case when v_compact_none then null else coalesce(v_compact, s.usage_compact) end,
             usage_compact_limit = case when v_compact_none then null else v_climit end,
             usage_compact_none = v_compact_none, usage_custom_config = coalesce(v_custom, s.usage_custom_config),
             usage_login = coalesce(v_login, s.usage_login),
             usage_node = p_node, usage_at = now() - make_interval(secs => v_age::double precision), usage_seen_at = now()
        from relay.partners p
       where p.partner_id = s.partner_id and p.node = p_node and s.session_id = m->>'session_id'
         and (s.usage_seen_at is null or s.usage_seen_at < now() - interval '10 minutes'
              or s.usage_node is distinct from p_node
              or s.usage_new is distinct from v_new or s.usage_out is distinct from v_out
              or s.usage_cache_read is distinct from v_cache or s.usage_sub is distinct from v_sub
              or (v_compact is not null and s.usage_compact is distinct from v_compact)
              or s.usage_compact_limit is distinct from case when v_compact_none then null else v_climit end
              or coalesce(s.usage_compact_none, false) is distinct from v_compact_none
              or (v_custom is not null and s.usage_custom_config is distinct from v_custom)
              or (v_login is not null and s.usage_login is distinct from v_login));
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_written := v_written + 1;
        update relay.partners q
           set usage_since_base = t.total
          from (select x.partner_id, (relay.partner_usage_json(x.partner_id) ->> 'total')::bigint as total
                  from relay.partner_sessions s2
                  join relay.partners x on x.partner_id = s2.partner_id
                 where s2.session_id = m->>'session_id' and x.node = p_node and x.usage_since_base is not null) t
         where q.partner_id = t.partner_id and t.total < q.usage_since_base;
      elsif exists (select 1 from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
                     where p.node = p_node and s.session_id = m->>'session_id') then
        v_same := v_same + 1;
      else
        v_reason := 'no_partner';
      end if;
    end if;
    if v_reason is not null then
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'written', v_written, 'unchanged', v_same)
    || case when jsonb_array_length(v_reasons) > 0
         then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
         else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_partner_usage_put(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_usage_put(text, jsonb) to service_role;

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
  v_via_pi boolean;
  v_own_report boolean;
  v_session text;
  v_user uuid;
  v_custom boolean;
  v_login text;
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
        when 'anthropic' then 'claude'
        when 'openai-codex' then 'codex'
        when 'xai' then 'grok'
        when 'minimax' then 'minimax'
        when 'minimax-cn' then 'minimax'
      end end;
    select s.usage_login into v_login from relay.partner_sessions s where s.partner_id = p_partner and s.session_id = v_session;
    if (v_engine = 'grok' and v_login is distinct from 'plan') or (v_engine in ('claude', 'codex') and v_login = 'key') then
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
  if v_engine = 'claude' and not v_via_pi then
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
