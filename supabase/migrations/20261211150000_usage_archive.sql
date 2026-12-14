begin;

alter table relay.partners
  add column if not exists usage_pruned_first_at timestamptz;

create or replace function relay.partner_session_add_usage_pruned()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if old.usage_at is not null then
    update relay.partners
       set usage_pruned = coalesce(usage_pruned, 0) + coalesce(old.usage_new, 0) + coalesce(old.usage_out, 0),
           usage_pruned_first_at = least(usage_pruned_first_at, old.started_at)
     where partner_id = old.partner_id;
  end if;
  return old;
end;
$function$;
revoke all on function relay.partner_session_add_usage_pruned() from public, anon, authenticated;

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
           'compact_limit', c.usage_compact_limit)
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
      when coalesce(jsonb_typeof(m->'compact'), '') <> 'number' or (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'
      when coalesce(jsonb_typeof(m->'age_s'), '') <> 'number' or (m->>'age_s')::numeric not between 0 and 604800 then 'bad_age'
      else null
    end;
    if v_reason is null then
      v_new := floor((m->>'new_tokens')::numeric);
      v_out := floor((m->>'output_tokens')::numeric);
      v_cache := floor((m->>'cache_read_tokens')::numeric);
      v_sub := floor((m->>'sub_tokens')::numeric);
      v_compact := floor((m->>'compact')::numeric);
      v_age := (m->>'age_s')::numeric;
      v_climit := case when coalesce(jsonb_typeof(m->'compact_limit'), '') = 'number' then
                    case when (m->>'compact_limit')::numeric = floor((m->>'compact_limit')::numeric)
                          and (m->>'compact_limit')::numeric between 2 and 10
                         then (m->>'compact_limit')::numeric::smallint end
                  end;
      update relay.partner_sessions s
         set usage_new = v_new, usage_out = v_out, usage_cache_read = v_cache, usage_sub = v_sub, usage_compact = v_compact,
             usage_compact_limit = v_climit,
             usage_node = p_node, usage_at = now() - make_interval(secs => v_age::double precision), usage_seen_at = now()
        from relay.partners p
       where p.partner_id = s.partner_id and p.node = p_node and s.session_id = m->>'session_id'
         and (s.usage_seen_at is null or s.usage_seen_at < now() - interval '10 minutes'
              or s.usage_node is distinct from p_node
              or s.usage_new is distinct from v_new or s.usage_out is distinct from v_out
              or s.usage_cache_read is distinct from v_cache or s.usage_sub is distinct from v_sub
              or s.usage_compact is distinct from v_compact
              or s.usage_compact_limit is distinct from v_climit);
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

create or replace function public.asn_relay_partner_usage_since(p_actor text, p_signed_user uuid, p_node text, p_partner_id text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_total bigint;
  v_at timestamptz := now();
begin
  if p_node is null or p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t
                   and public.asn_user_owns_node(p_signed_user, p_node)) then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  perform 1 from relay.partners p
    where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  v_total := (relay.partner_usage_json(p_partner_id) ->> 'total')::bigint;
  if v_total is null then
    return jsonb_build_object('ok', false, 'error', 'no_usage');
  end if;
  update relay.partners set usage_since_at = v_at, usage_since_base = v_total where partner_id = p_partner_id;
  return jsonb_build_object('ok', true, 'since_at', v_at, 'since_total', 0);
end;
$function$;
revoke all on function public.asn_relay_partner_usage_since(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_usage_since(text, uuid, text, text) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_partner_succeed(p_user uuid, p_caller text, p_predecessor text, p_node text, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_p relay.partners%rowtype;
  v_n relay.partners%rowtype;
  v_tenant uuid;
  v_a text;
  v_b text;
begin
  if p_user is null or p_predecessor is null or p_predecessor !~ '^p_[0-9a-f]{20}$'
     or p_node is null or p_name is null or char_length(p_name) not between 1 and 60 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_caller) or not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;

  select * into v_p from relay.partners where partner_id = p_predecessor;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_p.tenant_id is distinct from v_tenant then
    return jsonb_build_object('error', 'forbidden');
  end if;

  v_a := least(p_node, v_p.node);
  v_b := greatest(p_node, v_p.node);
  perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_a));
  if v_b <> v_a then
    perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_b));
  end if;

  select * into v_p from relay.partners where partner_id = p_predecessor for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_n from relay.partners where node = p_node and current_name = p_name for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_n.partner_id = v_p.partner_id then
    return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
  end if;
  if v_p.current_name is not null and exists (
       select 1 from relay.roster r where r.node = v_p.node and r.name = v_p.current_name and r.seen_at > now() - relay.online_window()) then
    return jsonb_build_object('error', 'predecessor_live');
  end if;

  update relay.partner_sessions set ended_at = now() where partner_id = v_p.partner_id and ended_at is null;
  delete from relay.partner_sessions s where s.partner_id = v_n.partner_id
    and s.session_id in (select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id);
  update relay.partner_sessions set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
  update relay.partners
     set usage_pruned = coalesce(usage_pruned, 0) + v_n.usage_pruned,
         usage_pruned_first_at = least(usage_pruned_first_at, v_n.usage_pruned_first_at)
   where partner_id = v_p.partner_id and v_n.usage_pruned is not null;
  delete from relay.partner_sessions s
    where s.partner_id = v_p.partner_id and s.ended_at is not null and s.session_id not in (
      select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id
      order by s2.started_at desc, s2.session_id limit 50);
  insert into relay.partner_names (partner_id, name, renamed_at)
    select v_p.partner_id, n.name, n.renamed_at from relay.partner_names n where n.partner_id = v_n.partner_id
    on conflict do nothing;
  update relay.messages set to_partner_id = v_p.partner_id where to_partner_id = v_n.partner_id;
  update relay.messages set from_partner_id = v_p.partner_id where from_partner_id = v_n.partner_id;
  update relay.partner_handovers set partner_id = v_p.partner_id where partner_id = v_n.partner_id and replaced_id is not null;
  delete from relay.partners where partner_id = v_n.partner_id;

  if v_p.current_name is not null and v_p.node = p_node and v_p.current_name <> p_name then
    insert into relay.partner_names (partner_id, name) values (v_p.partner_id, v_p.current_name);
  end if;
  update relay.partners
    set node = p_node, tenant_id = v_n.tenant_id, current_name = p_name, current_session = v_n.current_session,
        engine = coalesce(v_n.engine, engine), model = coalesce(v_n.model, model), updated_at = now()
    where partner_id = v_p.partner_id;
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user, v_n.partner_id);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;

commit;
