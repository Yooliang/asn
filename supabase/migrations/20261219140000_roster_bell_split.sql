begin;

alter table relay.roster_bell_conf add column if not exists status_skip_ready boolean not null default false;
alter table relay.roster_bell_conf add column if not exists ready_seconds int not null default 180 check (ready_seconds between 30 and 3600);
alter table relay.roster_bells add column if not exists pending_structural boolean not null default false;
alter table relay.nodes add column if not exists presence_ready_at timestamptz;

drop function if exists relay.roster_bell(text, boolean);

create or replace function relay.roster_bell(p_node text, p_changed boolean, p_structural boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_gap interval;
  v_ready interval;
  v_rung timestamptz;
  v_pending text[];
  v_topics jsonb;
  v_added boolean := false;
  v_struct boolean;
  v_skip boolean;
begin
  select n.tenant_id into v_tenant from relay.nodes n where n.id = p_node;
  if v_tenant is null or (not p_changed and not exists (select 1 from relay.roster_bells b where b.tenant_id = v_tenant and cardinality(b.pending_nodes) > 0)) then
    return jsonb_build_object('topics', '[]'::jsonb);
  end if;
  select make_interval(secs => c.gap_seconds) into v_gap from relay.roster_bell_conf c where c.id;
  v_gap := coalesce(v_gap, interval '30 seconds');
  insert into relay.roster_bells (tenant_id) values (v_tenant) on conflict (tenant_id) do nothing;
  select b.rung_at, b.pending_nodes, b.pending_structural into v_rung, v_pending, v_struct from relay.roster_bells b where b.tenant_id = v_tenant for update;
  if p_changed then
    if not (p_node = any (v_pending)) then
      v_pending := v_pending || p_node;
      v_added := true;
    end if;
    if p_structural and not v_struct then
      v_struct := true;
      v_added := true;
    end if;
  end if;
  if cardinality(v_pending) = 0 then
    return jsonb_build_object('topics', '[]'::jsonb);
  end if;
  if v_rung is not null and v_rung > now() - v_gap then
    if v_added then
      update relay.roster_bells set pending_nodes = v_pending, pending_structural = v_struct where tenant_id = v_tenant;
    end if;
    return jsonb_build_object('topics', '[]'::jsonb,
      'due_ms', least(ceil(extract(epoch from v_gap) * 1000), greatest(1, ceil(extract(epoch from (v_rung + v_gap - now())) * 1000)))::int);
  end if;
  select coalesce(c.status_skip_ready, false) and not v_struct, make_interval(secs => c.ready_seconds) into v_skip, v_ready from relay.roster_bell_conf c where c.id;
  v_skip := coalesce(v_skip, false);
  v_ready := coalesce(v_ready, make_interval(secs => 180));
  select coalesce(jsonb_agg(distinct o.bell_topic), '[]'::jsonb) into v_topics
    from relay.nodes o
    where o.status = 'active' and o.bell_topic is not null
      and o.tenant_id = v_tenant
      and o.last_seen_at > now() - interval '10 minutes'
      and not (cardinality(v_pending) = 1 and o.id = v_pending[1])
      and (not v_skip or o.presence_ready_at is null or o.presence_ready_at <= now() - v_ready);
  update relay.roster_bells
    set rung_at = case when v_skip and jsonb_array_length(v_topics) = 0 then rung_at else now() end,
        pending_nodes = '{}', pending_structural = false
    where tenant_id = v_tenant;
  return jsonb_build_object('topics', v_topics);
end;
$function$;

revoke all on function relay.roster_bell(text, boolean, boolean) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.asn_relay_roster(p_node text, p_agents jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_n int;
  v_old jsonb;
  v_new jsonb;
  v_changed boolean;
  v_old_bell jsonb;
  v_new_bell jsonb;
  v_old_names jsonb;
  v_new_names jsonb;
  v_bell jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_out jsonb;
  v_payload jsonb;
  v_lock_timeout text;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and (can_invite or can_roster)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_agents is null or jsonb_typeof(p_agents) <> 'array' or jsonb_array_length(p_agents) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select coalesce(jsonb_agg(c.v order by c.ord) filter (where c.reason is null), '[]'::jsonb),
         coalesce(jsonb_agg(left(coalesce(c.v->>'name', ''), 80) order by c.ord) filter (where c.reason is not null), '[]'::jsonb)
    into p_agents, v_dropped
    from (select a.v, a.ord,
                 case when jsonb_typeof(a.v) <> 'object' then 'not_object'
                      when jsonb_typeof(a.v->'name') is distinct from 'string' then 'bad_name'
                      when char_length(a.v->>'name') = 0 then 'empty'
                      when char_length(a.v->>'name') > 60 then 'too_long'
                      when char_length(coalesce(a.v->>'status', '')) > 20 then 'status_too_long'
                      when char_length(coalesce(a.v->>'cwd_label', '')) > 80 then 'cwd_label_too_long'
                 end as reason
            from jsonb_array_elements(p_agents) with ordinality as a(v, ord)) c;
  select coalesce(jsonb_agg(d.x order by d.o), '[]'::jsonb) into v_dropped
    from (select e.x, e.o from jsonb_array_elements(v_dropped) with ordinality as e(x, o) order by e.o limit 20) d;
  if jsonb_array_length(p_agents) = 0 and jsonb_array_length(v_dropped) > 0 then
    return jsonb_build_object('count', 0, 'changed', false, 'bell_topics', '[]'::jsonb, 'dropped', v_dropped);
  end if;
  select coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''), coalesce(r.detail, '')) order by r.name), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, '')) order by r.name), '[]'::jsonb),
         coalesce(jsonb_agg(r.name order by r.name), '[]'::jsonb)
    into v_old, v_old_bell, v_old_names from relay.roster r where r.node = p_node;
  delete from relay.roster where node = p_node;
  insert into relay.roster (node, name, status, cwd_label, engine, detail, context_pct, context_used, context_limit, mod_loaded, kind, receivable, model, hidden, elevated, declared_partner_id)
    select distinct on (a.v->>'name') p_node, a.v->>'name', nullif(a.v->>'status', ''), nullif(a.v->>'cwd_label', ''),
           case when a.v->>'engine' ~ '^[a-z][a-z0-9_-]{0,19}$' then a.v->>'engine' end,
           case when jsonb_typeof(a.v->'detail') = 'string' then nullif(left(btrim(a.v->>'detail'), 80), '') end,
           case when jsonb_typeof(a.v->'context_pct') = 'number' and (a.v->>'context_pct')::numeric between 0 and 100 then round((a.v->>'context_pct')::numeric)::smallint end,
           case when jsonb_typeof(a.v->'context_used') = 'number' and (a.v->>'context_used')::numeric between 0 and 100000000 and (a.v->>'context_used')::numeric = trunc((a.v->>'context_used')::numeric) then (a.v->>'context_used')::bigint end,
           case when jsonb_typeof(a.v->'context_limit') = 'number' and (a.v->>'context_limit')::numeric between 1 and 100000000 and (a.v->>'context_limit')::numeric = trunc((a.v->>'context_limit')::numeric) then (a.v->>'context_limit')::bigint end,
           case when jsonb_typeof(a.v->'mod_loaded') = 'boolean' then (a.v->>'mod_loaded')::boolean end,
           case when jsonb_typeof(a.v->'kind') = 'string' and a.v->>'kind' ~ '^[a-z][a-z0-9_-]{0,19}$' then a.v->>'kind' else 'window' end,
           case when jsonb_typeof(a.v->'receivable') = 'boolean' then (a.v->>'receivable')::boolean else true end,
           case when jsonb_typeof(a.v->'model') = 'string' then nullif(left(btrim(a.v->>'model'), 60), '') end,
           case when jsonb_typeof(a.v->'hidden') = 'boolean' then (a.v->>'hidden')::boolean end,
           case when jsonb_typeof(a.v->'elevated') = 'boolean' and (a.v->>'elevated')::boolean then true end,
           case when jsonb_typeof(a.v->'partner_id') = 'string' and a.v->>'partner_id' ~ '^p_[0-9a-f]{20}$'
                     and (select count(*) from jsonb_array_elements(p_agents) b(v) where b.v->>'partner_id' = a.v->>'partner_id') = 1
                then a.v->>'partner_id' end
    from jsonb_array_elements(p_agents) with ordinality as a(v, ord)
    order by a.v->>'name', a.ord desc;
  get diagnostics v_n = row_count;
  update relay.partners p set last_active_at = t.at
    from (select a.v->>'name' as name, max(least(to_timestamp((a.v->>'active_at')::numeric::double precision / 1000), now())) as at
            from jsonb_array_elements(p_agents) a(v)
            where jsonb_typeof(a.v->'active_at') = 'number' and (a.v->>'active_at')::numeric between 1 and 9007199254740991
            group by a.v->>'name') t
    where p.node = p_node and p.current_name = t.name and t.at > now() - interval '30 days'
      and (p.last_active_at is null or p.last_active_at <= t.at - interval '10 seconds');
  select coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''), coalesce(r.detail, '')) order by r.name), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, '')) order by r.name), '[]'::jsonb),
         coalesce(jsonb_agg(r.name order by r.name), '[]'::jsonb)
    into v_new, v_new_bell, v_new_names from relay.roster r where r.node = p_node;
  v_changed := v_old is distinct from v_new;
  v_bell := relay.roster_bell(p_node, v_old_bell is distinct from v_new_bell, v_old_names is distinct from v_new_names);
  v_topics := v_bell->'topics';
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    select jsonb_build_object('agents', coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'name', r.name, 'status', r.status, 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'context_used', r.context_used, 'context_limit', r.context_limit,
             'mod_loaded', r.mod_loaded, 'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated)) order by r.name), '[]'::jsonb))
      into v_payload from relay.roster r where r.node = p_node;
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'roster', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = case when r.hash = excluded.hash then r.payload else excluded.payload end,
          hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'roster 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  v_out := jsonb_build_object('count', v_n, 'changed', v_changed, 'bell_topics', v_topics);
  if v_bell ? 'due_ms' then
    v_out := v_out || jsonb_build_object('bell_due_ms', v_bell->'due_ms');
  end if;
  if jsonb_array_length(v_dropped) > 0 then
    v_out := v_out || jsonb_build_object('dropped', v_dropped);
  end if;
  return v_out;
end;
$function$;

revoke all on function public.asn_relay_roster(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_roster(text, jsonb) to service_role;

create or replace function public.asn_relay_set_presence_ready(p_node text, p_ready boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_ready is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_ready then
    update relay.nodes set presence_ready_at = now()
      where id = p_node and (presence_ready_at is null or presence_ready_at <= now() - interval '45 seconds');
  else
    update relay.nodes set presence_ready_at = null where id = p_node and presence_ready_at is not null;
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_set_presence_ready(text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_set_presence_ready(text, boolean) to service_role;

commit;
