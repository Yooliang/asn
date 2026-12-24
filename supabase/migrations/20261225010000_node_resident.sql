begin;

alter table relay.nodes add column if not exists resident boolean;

create or replace function public.asn_relay_set_node_caps(p_node text, p_caps jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_k text;
  v_n int;
begin
  if p_caps is null or jsonb_typeof(p_caps) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_k in select jsonb_object_keys(p_caps) loop
    if v_k not in ('login_phone', 'ask_serve', 'ask_show', 'cloud_presence', 'room_perm', 'residency')
       or jsonb_typeof(p_caps -> v_k) <> 'number'
       or (p_caps ->> v_k) !~ '^([1-9]|[1-9][0-9])$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  if (p_caps ->> 'residency')::int in (1, 2) then
    update relay.nodes set resident = (p_caps ->> 'residency')::int = 1
      where id = p_node and status = 'active' and kind = 'cloud'
        and resident is distinct from ((p_caps ->> 'residency')::int = 1);
  end if;
  update relay.nodes set caps = p_caps, caps_at = now()
    where id = p_node and status = 'active'
      and (caps is distinct from p_caps or caps_at is null or caps_at <= now() - relay.online_window() * 3);
  get diagnostics v_n = row_count;
  if v_n = 0 and not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_list(p_tenant uuid, p_include_web boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id, 'name', n.name, 'kind', n.kind, 'machine', n.machine,
    'online', relay.node_online(n.id),
    'presence', case when relay.node_online(n.id) then 'live'
                     when n.last_seen_at > now() - interval '24 hours' then 'recent' else 'idle' end,
    'last_seen_at', n.last_seen_at,
    'last_active_at', n.last_active_at,
    'claude_mod', case when n.claude_mod is null then null else n.claude_mod || jsonb_build_object('updated_at', n.claude_mod_at) end,
    'avatar_updated_at', case when n.avatar is null then null else n.avatar_updated_at end,
    'archived_keys', coalesce((select jsonb_agg(a.key order by a.key) from relay.partner_archives a
                                where a.tenant_id is not distinct from p_tenant and a.node = n.id), '[]'::jsonb),
    'agents', coalesce((
      select jsonb_agg(jsonb_build_object('name', r.name, 'status', r.status, 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'context_used', r.context_used, 'context_limit', r.context_limit, 'mod_loaded', r.mod_loaded,
        'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
        'partner_id', coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end),
        'online', true,
        'last_active_at', pt.last_active_at,
        'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
        'archived', relay.partner_archived(p_tenant, pt.partner_id, 'n:' || n.id || '/' || r.name))
        || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end order by r.name)
      from relay.roster r
      left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                           where p.node = n.id and p.partner_id = coalesce(
                             (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                             relay.partner_resolve(r.node, r.name, true),
                             r.declared_partner_id)) pt on true
      left join lateral (select relay.partner_usage_json(pt.partner_id) as j) us on true
      where r.node = n.id and r.seen_at > now() - relay.online_window()
    ), '[]'::jsonb),
    'offline_agents', coalesce((
      select jsonb_agg(o.j order by o.name, o.src)
      from (
        select r.name as name, 0 as src, jsonb_build_object('name', r.name, 'status', 'offline', 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'context_used', r.context_used, 'context_limit', r.context_limit, 'mod_loaded', r.mod_loaded,
          'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
          'partner_id', coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end),
          'online', false,
          'last_active_at', pt.last_active_at,
          'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
          'last_seen_at', r.seen_at,
          'archived', relay.partner_archived(p_tenant, pt.partner_id, 'n:' || n.id || '/' || r.name))
          || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end as j
        from relay.roster r
        left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                             where p.node = n.id and p.partner_id = coalesce(
                               (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                               relay.partner_resolve(r.node, r.name, true),
                               r.declared_partner_id)) pt on true
        left join lateral (select relay.partner_usage_json(pt.partner_id) as j) us on true
        where r.node = n.id and r.seen_at <= now() - relay.online_window() and r.seen_at > now() - interval '30 days'
        union all
        select q.name, 1, q.j
        from (
          select p.current_name as name, jsonb_build_object('name', p.current_name, 'status', 'offline', 'cwd_label', null, 'engine', p.engine, 'detail', null, 'context_pct', null, 'context_used', null, 'context_limit', null, 'mod_loaded', null,
            'kind', 'window', 'receivable', true, 'model', p.model, 'hidden', null, 'elevated', null,
            'partner_id', p.partner_id,
            'online', false,
            'last_active_at', p.last_active_at,
            'avatar_updated_at', case when p.avatar is null then null else p.avatar_updated_at end,
            'last_seen_at', greatest(p.last_active_at, p.updated_at),
            'archived', false)
            || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end as j
          from relay.partners p
          left join lateral (select relay.partner_usage_json(p.partner_id) as j) us on true
          where p.node = n.id and p.current_name is not null
            and greatest(p.last_active_at, p.updated_at) > now() - interval '30 days'
            and not relay.partner_archived(p_tenant, p.partner_id, 'n:' || n.id || '/' || p.current_name)
            and not exists (select 1 from relay.roster r where r.node = n.id and r.seen_at > now() - interval '30 days'
                              and (r.partner_id = p.partner_id or r.declared_partner_id = p.partner_id or (r.partner_id is null and r.declared_partner_id is null and r.name = p.current_name)))
          order by greatest(p.last_active_at, p.updated_at) desc, p.partner_id
          limit 50
        ) q
      ) o
    ), '[]'::jsonb),
    'archived_agents', coalesce((
      select jsonb_agg(z.j order by z.name, z.partner_id)
      from (
        select w.name, p.partner_id, jsonb_build_object('name', w.name, 'status', 'offline', 'cwd_label', null, 'engine', p.engine, 'detail', null, 'context_pct', null, 'context_used', null, 'context_limit', null, 'mod_loaded', null,
          'kind', 'window', 'receivable', true, 'model', p.model, 'hidden', null, 'elevated', null,
          'partner_id', p.partner_id,
          'online', false,
          'last_active_at', p.last_active_at,
          'avatar_updated_at', case when p.avatar is null then null else p.avatar_updated_at end,
          'last_seen_at', greatest(p.last_active_at, p.updated_at),
          'archived', true) as j
        from relay.partners p
        cross join lateral (select coalesce(p.current_name, (select pn.name from relay.partner_names pn
                                                              where pn.partner_id = p.partner_id order by pn.renamed_at desc limit 1)) as name) w
        where p.node = n.id and w.name is not null
          and greatest(p.last_active_at, p.updated_at) > now() - interval '30 days'
          and relay.partner_archived(p_tenant, p.partner_id, 'n:' || n.id || '/' || p.current_name)
          and not exists (select 1 from relay.roster r where r.node = n.id and r.seen_at > now() - interval '30 days'
                            and (r.partner_id = p.partner_id or r.declared_partner_id = p.partner_id or (r.partner_id is null and r.declared_partner_id is null and r.name = p.current_name)))
        order by greatest(p.last_active_at, p.updated_at) desc, p.partner_id
        limit 50
      ) z
    ), '[]'::jsonb),
    'asn', coalesce((
      select jsonb_agg(jsonb_build_object('window_name', p.window_name, 'version', p.version, 'status', p.status, 'psm', p.psm, 'updated_at', p.updated_at, 'kind', p.kind, 'update_state', p.update_state) order by p.window_name)
      from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()
    ), '[]'::jsonb),
    'asn_last', (
      select jsonb_build_object('version', p.version, 'updated_at', p.updated_at)
      from relay.asn_presence p where p.node = n.id order by p.updated_at desc limit 1
    ),
    'min_supported', (
      select d.version from (
        select distinct on (p.node) p.node, p.version
        from relay.asn_presence p join relay.nodes x on x.id = p.node
        where x.status = 'active' and x.tenant_id is not distinct from p_tenant
          and p.updated_at >= now() - interval '14 days'
        order by p.node, p.updated_at desc
      ) d
      order by string_to_array(substring(d.version from '^([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})'), '.')::int[]
      limit 1
    )) || case when n.kind = 'cloud' and n.resident is not null then jsonb_build_object('resident', n.resident) else '{}'::jsonb end order by n.id), '[]'::jsonb)
  from relay.nodes n where n.status = 'active' and n.tenant_id is not distinct from p_tenant
    and (coalesce(p_include_web, false) or coalesce(n.kind, '') <> 'web');
$function$;
revoke all on function public.asn_relay_list(uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_list(uuid, boolean) to service_role;

commit;
