begin;

alter table relay.partner_sessions
  add column if not exists usage_compact_none boolean;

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
           'custom_config', c.usage_custom_config)
         - case when coalesce(c.usage_compact_none, false) then array['compact', 'compact_limit'] else array[]::text[] end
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
              or (v_custom is not null and s.usage_custom_config is distinct from v_custom));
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

commit;
