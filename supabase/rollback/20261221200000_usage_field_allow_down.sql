begin;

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

drop table if exists relay.usage_field_allow;

commit;
