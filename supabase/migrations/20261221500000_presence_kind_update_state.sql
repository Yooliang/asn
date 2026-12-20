begin;

alter table relay.asn_presence
  add column if not exists kind text,
  add column if not exists update_state text;
alter table relay.asn_presence drop constraint if exists asn_presence_kind_check;
alter table relay.asn_presence add constraint asn_presence_kind_check check (kind is null or kind in ('cloud-agent-node', 'cloud-agent-python', 'muse'));
alter table relay.asn_presence drop constraint if exists asn_presence_update_state_check;
alter table relay.asn_presence add constraint asn_presence_update_state_check check (update_state is null or update_state in ('current', 'available', 'failed'));

drop function if exists public.asn_relay_asn_presence_set(text, text, text, text, text, boolean);

create or replace function public.asn_relay_asn_presence_set(p_node text, p_window text, p_version text, p_status text, p_psm text, p_foreground boolean default null, p_kind text default null, p_update_state text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_window text := btrim(p_window);
  v_psm text := nullif(btrim(coalesce(p_psm, '')), '');
  v_payload jsonb;
  v_lock_timeout text;
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_status = 'offline' then
    update relay.asn_presence set version = case when p_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$' then p_version else version end,
      fg_at = null,
      updated_at = least(updated_at, now() - relay.online_window() - interval '1 second')
     where node = p_node and window_name = v_window;
  else
    if p_status is null or p_status not in ('online', 'away', 'busy')
       or p_version is null or p_version !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$'
       or (v_psm is not null and (char_length(v_psm) > 80 or v_psm ~ '[[:cntrl:]]')) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.asn_presence where node = p_node and window_name = v_window) then
      delete from relay.asn_presence where node = p_node and window_name in (
        select window_name from relay.asn_presence
         where node = p_node and updated_at <= now() - relay.online_window()
         order by updated_at asc
         limit greatest((select count(*)::int from relay.asn_presence where node = p_node) - 19, 0));
      if (select count(*) from relay.asn_presence where node = p_node) >= 20 then
        return jsonb_build_object('error', 'too_many');
      end if;
    end if;
    insert into relay.asn_presence (node, window_name, version, status, psm, updated_at, fg_at, kind, update_state)
      values (p_node, v_window, p_version, p_status, v_psm, now(), case when p_foreground is false then null else now() end,
              case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse') then p_kind end,
              case when p_update_state in ('current', 'available', 'failed') then p_update_state end)
    on conflict (node, window_name) do update
      set version = excluded.version, status = excluded.status, psm = excluded.psm, updated_at = excluded.updated_at, fg_at = excluded.fg_at,
          kind = excluded.kind, update_state = excluded.update_state;
  end if;
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    if p_status = 'offline' then
      v_payload := jsonb_build_object('window_name', v_window, 'status', 'offline');
    else
      v_payload := jsonb_build_object('window_name', v_window, 'version', p_version, 'status', p_status);
      if v_psm is not null then
        v_payload := v_payload || jsonb_build_object('psm', v_psm);
      end if;
      if p_foreground is not null then
        v_payload := v_payload || jsonb_build_object('foreground', p_foreground);
      end if;
    end if;
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'presence', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = excluded.payload, hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'presence 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean, text, text) to service_role;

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
    )) order by n.id), '[]'::jsonb)
  from relay.nodes n where n.status = 'active' and n.tenant_id is not distinct from p_tenant
    and (coalesce(p_include_web, false) or coalesce(n.kind, '') <> 'web');
$function$;
revoke all on function public.asn_relay_list(uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_list(uuid, boolean) to service_role;

create or replace function public.asn_relay_latest_version()
 returns text
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select r.version
    from public.asn_site_releases r
   order by string_to_array(r.version, '.')::int[] desc
   limit 1
$function$;
revoke all on function public.asn_relay_latest_version() from public, anon, authenticated;
grant execute on function public.asn_relay_latest_version() to service_role;

commit;
