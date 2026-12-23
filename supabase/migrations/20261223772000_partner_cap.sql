begin;

alter table relay.site_limits drop constraint if exists site_limits_key_check;
alter table relay.site_limits drop constraint if exists site_limits_value_check;
alter table relay.site_limits add constraint site_limits_value_check check (
  (key in ('node_cap_total', 'node_cap_cloud') and value between 1 and 1000)
  or (key in ('attach_mb_total', 'attach_mb_ai') and value between 1 and 102400)
  or (key = 'attach_keep_days' and value between 1 and 3650)
  or (key = 'partner_cap' and value between 1 and 100000)
);
alter table relay.account_limits drop constraint if exists account_limits_key_check;
alter table relay.account_limits drop constraint if exists account_limits_value_check;
alter table relay.account_limits add constraint account_limits_value_check check (
  (key in ('node_cap_total', 'node_cap_cloud') and value between 1 and 1000)
  or (key in ('attach_mb_total', 'attach_mb_ai') and value between 1 and 102400)
  or (key = 'attach_keep_days' and value between 1 and 3650)
  or (key = 'partner_cap' and value between 1 and 100000)
);

create or replace function relay.partner_cap(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select a.value from relay.account_limits a where a.user_id = p_user and a.key = 'partner_cap'),
    (select s.value from relay.site_limits s where s.key = 'partner_cap'))
$function$;
revoke all on function relay.partner_cap(uuid) from public, anon, authenticated;
grant execute on function relay.partner_cap(uuid) to service_role;

create or replace function relay.partner_count(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select count(*)::integer
    from relay.nodes n join relay.partners p on p.node = n.id
   where n.owner_user = p_user and n.status = 'active'
     and coalesce(p.engine, '') <> 'asn'
     and (p.current_name is not null
          or exists (select 1 from relay.partner_claims c where c.partner_id = p.partner_id and c.created_at > now() - interval '10 minutes'))
     and not relay.partner_archived(n.tenant_id, p.partner_id, 'n:' || n.id || '/' || p.current_name)
$function$;
revoke all on function relay.partner_count(uuid) from public, anon, authenticated;
grant execute on function relay.partner_count(uuid) to service_role;

create or replace function relay.partner_cap_hit(p_node text, p_launching boolean default false) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_cap integer;
  v_used integer;
begin
  select owner_user into v_owner from relay.nodes where id = p_node;
  v_cap := relay.partner_cap(v_owner);
  if v_owner is null or v_cap is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtext('partner_cap:' || v_owner::text));
  v_used := relay.partner_count(v_owner);
  if p_launching then
    v_used := v_used + (
      select count(*) from relay.nodes n join relay.launches l on l.node = n.id
       where n.owner_user = v_owner and n.status = 'active'
         and (l.status in ('pending', 'taken') and l.created_at > now() - interval '10 minutes'
              or l.status in ('ok', 'unconfirmed') and l.done_at > now() - interval '3 minutes')
         and l.partner_id is not null
         and not exists (select 1 from relay.partners p where p.partner_id = l.partner_id));
  end if;
  if v_used < v_cap then
    return null;
  end if;
  return jsonb_build_object('error', 'partner_cap', 'used', v_used, 'cap', v_cap);
end;
$function$;
revoke all on function relay.partner_cap_hit(text, boolean) from public, anon, authenticated;
grant execute on function relay.partner_cap_hit(text, boolean) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_partner_sync_core(p_node text, p_windows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant uuid;
  v_dup_names text[];
  v_dup_sess text[];
  v_dup_ids text[];
  v_sent text[];
  w record;
  v_pid text;
  v_p relay.partners%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_released text[] := array[]::text[];
  v_used text[] := array[]::text[];
  v_result jsonb;
  v_new boolean;
  v_replaced text;
  v_legacy boolean;
  v_lock integer;
  v_hit jsonb;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_windows is null or jsonb_typeof(p_windows) <> 'array' or jsonb_array_length(p_windows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_legacy := not exists (select 1 from jsonb_array_elements(p_windows) a where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$');
  select coalesce(jsonb_agg(c.v order by c.ord) filter (where c.reason is null), '[]'::jsonb),
         coalesce(jsonb_agg(case when jsonb_typeof(c.v->'name') = 'string' then left(c.v->>'name', 80) else '' end order by c.ord) filter (where c.reason is not null and c.reason <> 'released'), '[]'::jsonb),
         coalesce(array_agg(distinct c.v->>'session_id') filter (where c.reason is not null and jsonb_typeof(c.v) = 'object'
                    and jsonb_typeof(c.v->'session_id') = 'string' and (c.v->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$'), array[]::text[])
    into p_windows, v_dropped, v_released
    from (select a.v, a.ord,
                 case when jsonb_typeof(a.v) = 'object' and a.v->>'released' = 'true' then 'released'
                      when jsonb_typeof(a.v) <> 'object' then 'not_object'
                      when jsonb_typeof(a.v->'name') is distinct from 'string' then 'bad_name'
                      when char_length(a.v->>'name') not between 1 and 60 then 'bad_length'
                      when (a.v->>'name') ~ '[[:cntrl:]]' then 'control_char'
                 end as reason
            from jsonb_array_elements(p_windows) with ordinality as a(v, ord)) c;
  select coalesce(jsonb_agg(d.x order by d.o), '[]'::jsonb) into v_dropped
    from (select e.x, e.o from jsonb_array_elements(v_dropped) with ordinality as e(x, o) order by e.o limit 20) d;

  v_hit := relay.partner_cap_hit(p_node);
  perform pg_advisory_xact_lock(hashtext('partner_sync:' || p_node));
  select tenant_id into v_tenant from relay.nodes where id = p_node;
  for v_lock in
    select distinct hashtext('partner_id:' || (a->>'partner_id')) from jsonb_array_elements(p_windows) a
      where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' order by 1
  loop
    perform pg_advisory_xact_lock(v_lock);
  end loop;

  select coalesce(array_agg(r), array[]::text[]) into v_released from unnest(v_released) r
    where not exists (select 1 from jsonb_array_elements(p_windows) a where a->>'session_id' = r);
  if array_length(v_released, 1) is not null then
    with tgt as (
      select p.partner_id, p.current_name as old_name from relay.partners p
        where p.node = p_node and p.current_name is not null and p.current_session = any (v_released)
        for update of p),
    upd as (
      update relay.partners p set current_name = null, updated_at = now()
        from tgt where p.partner_id = tgt.partner_id
        returning tgt.partner_id, tgt.old_name),
    bump as (
      update relay.partner_names n set renamed_at = now()
        from upd where n.partner_id = upd.partner_id and n.name = upd.old_name
          and n.renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = n.partner_id and m.name = n.name)
        returning n.partner_id)
    insert into relay.partner_names (partner_id, name)
      select u.partner_id, u.old_name from upd u where u.partner_id not in (select partner_id from bump);
  end if;

  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_names from (
    select a->>'name' as n from jsonb_array_elements(p_windows) a group by 1 having count(*) > 1) s;
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_sess from (
    select a->>'session_id' as n from jsonb_array_elements(p_windows) a
    where (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' group by 1 having count(*) > 1) s;
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_ids from (
    select a->>'partner_id' as n from jsonb_array_elements(p_windows) a
    where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' group by 1 having count(*) > 1) s;
  select coalesce(array_agg(a->>'partner_id'), array[]::text[]) into v_sent
    from jsonb_array_elements(p_windows) a where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$';

  for w in
    select a->>'name' as name,
           case when (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' then a->>'session_id' end as sess,
           case when (a->>'engine') ~ '^[a-z][a-z0-9_-]{0,19}$' then a->>'engine' end as engine,
           left(nullif(btrim(coalesce(a->>'model', '')), ''), 60) as model,
           case when (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' then a->>'partner_id' end as sent
    from jsonb_array_elements(p_windows) with ordinality as t(a, ord)
    order by exists (select 1 from relay.partners p where p.node = p_node and p.partner_id = a->>'partner_id') desc,
             coalesce((a->>'partner_id') ~ '^p_[0-9a-f]{20}$', false) desc,
             ord
  loop
    if w.name = any(v_dup_names) or (w.sess is not null and w.sess = any(v_dup_sess))
       or (w.sent is not null and w.sent = any(v_dup_ids)) then
      continue;
    end if;
    v_pid := null;
    v_new := false;
    v_replaced := null;
    v_p := null;

    if w.sent is not null then
      select * into v_p from relay.partners where partner_id = w.sent for update;
      if v_p.partner_id is null then
        select p.partner_id into v_pid
          from relay.partner_handovers h join relay.partners p on p.partner_id = h.partner_id
          where h.replaced_id = w.sent and h.to_node = p_node and p.node = p_node
          order by h.at desc, p.partner_id limit 1;
        if v_pid is null then
          v_pid := w.sent;
          v_new := true;
        else
          v_replaced := w.sent;
          select * into v_p from relay.partners where partner_id = v_pid for update;
        end if;
      elsif v_p.node <> p_node then
        v_refused := v_refused || to_jsonb(w.sent);
        continue;
      else
        v_pid := w.sent;
      end if;
    elsif v_legacy then
      if w.sess is not null then
        select p.partner_id into v_pid
          from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
          where s.session_id = w.sess and p.node = p_node
          order by s.ended_at desc nulls first, p.updated_at desc, p.partner_id limit 1;
      end if;
      if v_pid is not null then
        select * into v_p from relay.partners where partner_id = v_pid for update;
      else
        select * into v_p from relay.partners where node = p_node and current_name = w.name for update;
        v_pid := v_p.partner_id;
        if v_pid is null then
          v_new := true;
          v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
        end if;
      end if;
    else
      if w.sess is null then
        continue;
      end if;
      select p.partner_id into v_pid
        from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
        where s.session_id = w.sess and p.node = p_node and p.partner_id <> all (v_sent || v_used)
        order by s.ended_at desc nulls first, p.updated_at desc, p.partner_id limit 1;
      if v_pid is null then
        v_new := true;
        v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
      else
        select * into v_p from relay.partners where partner_id = v_pid for update;
      end if;
    end if;
    if not v_legacy and v_pid = any(v_used) then
      continue;
    end if;
    if v_new and w.engine is distinct from 'asn'
       and not exists (select 1 from relay.launches l where l.node = p_node and l.partner_id = w.sent) then
      v_hit := relay.partner_cap_hit(p_node);
      if v_hit is not null then
        if jsonb_array_length(v_dropped) < 20 then
          v_dropped := v_dropped || to_jsonb(w.name);
        end if;
        continue;
      end if;
    end if;

    if v_new or v_p.current_name is distinct from w.name then
      with d as (
        update relay.partners set current_name = null, updated_at = now()
          where node = p_node and current_name = w.name and partner_id <> v_pid
          returning partner_id),
      bump as (
        update relay.partner_names n set renamed_at = now()
          from d where n.partner_id = d.partner_id and n.name = w.name
            and n.renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = n.partner_id and m.name = n.name)
          returning n.partner_id)
      insert into relay.partner_names (partner_id, name) select d.partner_id, w.name from d where d.partner_id not in (select partner_id from bump);
    end if;

    if v_new then
      insert into relay.partners (partner_id, tenant_id, node, current_name, current_session, engine, model)
        values (v_pid, v_tenant, p_node, w.name, w.sess, w.engine, w.model);
      if w.sess is not null then
        insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess);
      end if;
      v_p := null;
    elsif v_p.current_name is distinct from w.name then
      if v_p.current_name is not null then
        update relay.partner_names set renamed_at = now() where partner_id = v_pid and name = v_p.current_name
          and renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = v_pid and m.name = v_p.current_name);
        if not found then
          insert into relay.partner_names (partner_id, name) values (v_pid, v_p.current_name);
        end if;
      end if;
      update relay.partners set current_name = w.name, updated_at = now() where partner_id = v_pid;
    end if;

    if v_p.partner_id is not null and w.sess is not null and v_p.current_session is distinct from w.sess then
      update relay.partner_sessions set ended_at = now()
        where partner_id = v_pid and ended_at is null and session_id <> w.sess;
      insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess)
        on conflict (partner_id, session_id) do update set ended_at = null;
      update relay.partners set current_session = w.sess, updated_at = now() where partner_id = v_pid;
      delete from relay.partner_sessions s
        where s.partner_id = v_pid and s.ended_at is not null and s.session_id not in (
          select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_pid
          order by s2.started_at desc, s2.session_id limit 50);
    end if;

    if w.sent is not null and w.sess is not null then
      update relay.partner_sessions s set ended_at = now() from relay.partners p
        where s.partner_id = p.partner_id and p.node = p_node and s.session_id = w.sess and s.ended_at is null and p.partner_id <> v_pid;
      update relay.partners set current_session = null
        where node = p_node and current_session = w.sess and partner_id <> v_pid;
      update relay.partner_sessions set ended_at = null where partner_id = v_pid and session_id = w.sess and ended_at is not null;
    end if;

    update relay.partners set engine = coalesce(w.engine, engine), model = coalesce(w.model, model), updated_at = now()
      where partner_id = v_pid
        and (engine is distinct from coalesce(w.engine, engine) or model is distinct from coalesce(w.model, model)
             or updated_at < now() - interval '1 minute');

    v_used := v_used || v_pid;
    v_out := v_out || jsonb_build_array(jsonb_build_object('name', w.name, 'partner_id', v_pid)
      || case when v_replaced is null then '{}'::jsonb else jsonb_build_object('replaced', v_replaced) end);
  end loop;
  v_result := jsonb_build_object('partners', v_out);
  if jsonb_array_length(v_dropped) > 0 then
    v_result := v_result || jsonb_build_object('dropped', v_dropped);
  end if;
  if jsonb_array_length(v_refused) > 0 then
    v_result := v_result || jsonb_build_object('refused', v_refused);
  end if;
  return v_result;
end;
$function$;

revoke all on function public.asn_relay_partner_sync_core(text, jsonb) from public, anon, authenticated;

create or replace function public.asn_relay_partner_claim(p_node text, p_claim_key text, p_engine text default null, p_model text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_pid text;
  v_hit jsonb;
begin
  if p_claim_key is null or p_claim_key !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_engine is not null and p_engine !~ '^[a-z][a-z0-9_-]{0,19}$' then p_engine := null; end if;
  if p_model is not null and char_length(p_model) > 60 then p_model := null; end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  perform pg_advisory_xact_lock(hashtext('partner_claim:' || p_node || ':' || p_claim_key));
  select partner_id into v_pid from relay.partner_claims where node = p_node and claim_key = p_claim_key;
  if v_pid is not null then
    return jsonb_build_object('ok', true, 'partner_id', v_pid, 'existing', true);
  end if;
  if p_engine is distinct from 'asn' then
    v_hit := relay.partner_cap_hit(p_node);
    if v_hit is not null then
      return v_hit;
    end if;
  end if;
  loop
    v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
    exit when not exists (select 1 from relay.partners where partner_id = v_pid);
  end loop;
  insert into relay.partners (partner_id, tenant_id, node, engine, model) values (v_pid, v_tenant, p_node, p_engine, p_model);
  insert into relay.partner_claims (node, claim_key, partner_id) values (p_node, p_claim_key, v_pid);
  return jsonb_build_object('ok', true, 'partner_id', v_pid, 'existing', false);
end;
$function$;

revoke all on function public.asn_relay_partner_claim(text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_claim(text, text, text, text) to service_role;

create or replace function public.asn_relay_launch(p_actor text, p_node text, p_profile text, p_name text, p_cwd text, p_first text, p_signed_user uuid, p_pi_provider text, p_pi_model text, p_model text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_l jsonb;
  v_topic text;
  v_max int;
  v_id uuid;
  v_t uuid;
  v_pid text;
  v_hit jsonb;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select launcher, bell_topic into v_l, v_topic from relay.nodes
    where id = p_node and status = 'active' and tenant_id is not distinct from v_t;
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_l is null then
    return jsonb_build_object('error', 'no_launcher');
  end if;
  if not public.asn_relay_launch_name_ok(p_name) then
    return jsonb_build_object('error', 'bad_name');
  end if;
  if p_profile is null or not exists (select 1 from jsonb_array_elements(v_l->'profiles') p where p->>'id' = p_profile) then
    return jsonb_build_object('error', 'bad_profile');
  end if;
  if p_cwd is null or not exists (select 1 from jsonb_array_elements_text(v_l->'cwd_allow') c where c = p_cwd) then
    return jsonb_build_object('error', 'bad_cwd');
  end if;
  if p_first is not null and char_length(p_first) > 4000 then
    return jsonb_build_object('error', 'bad_first_message');
  end if;
  if p_model is not null and (p_pi_provider is not null or p_pi_model is not null or not relay.valid_model_id(p_model)) then
    return jsonb_build_object('error', 'bad_model');
  end if;
  if (p_pi_provider is null) <> (p_pi_model is null)
     or (p_pi_provider is not null and not (relay.valid_model_id(p_pi_provider) and relay.valid_model_id(p_pi_model))) then
    return jsonb_build_object('error', 'bad_pi_model');
  end if;
  if p_model is not null and (v_l->'launch_model') is distinct from 'true'::jsonb then
    return jsonb_build_object('error', 'model_unsupported');
  end if;
  if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_name) and seen_at > now() - relay.online_window())
     or exists (select 1 from relay.launches where node = p_node and lower(name) = lower(p_name)
                and (status in ('pending', 'taken') and created_at > now() - interval '10 minutes'
                     or status in ('ok', 'unconfirmed') and done_at > now() - interval '3 minutes')) then
    return jsonb_build_object('error', 'name_taken');
  end if;
  v_hit := relay.partner_cap_hit(p_node, true);
  if v_hit is not null then
    return v_hit;
  end if;
  v_max := coalesce((v_l->>'max_per_hour')::int, 6);
  if (select count(*) from relay.launches where node = p_node and created_at > now() - interval '1 hour') >= v_max then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if p_pi_provider is null and exists (select 1 from jsonb_array_elements(v_l->'profiles') p where p->>'id' = p_profile and p->>'engine' = 'claude') then
    loop
      v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
      exit when not exists (select 1 from relay.partners where partner_id = v_pid)
            and not exists (select 1 from relay.launches where partner_id = v_pid)
            and not exists (select 1 from relay.partner_claims where partner_id = v_pid);
    end loop;
  end if;
  insert into relay.launches (requested_by, node, profile, name, cwd, first_message, tenant_id, pi_provider, pi_model, model, partner_id)
    values (p_actor, p_node, p_profile, p_name, p_cwd, nullif(p_first, ''), v_t, p_pi_provider, p_pi_model, p_model, v_pid)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic)
    || case when v_pid is null then '{}'::jsonb else jsonb_build_object('partner_id', v_pid) end;
end;
$function$;

revoke all on function public.asn_relay_launch(text, text, text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_launch(text, text, text, text, text, text, uuid, text, text, text) to service_role;

create or replace function public.asn_relay_limit_set(p_key text, p_value integer, p_user uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_max integer := case
    when p_key in ('node_cap_total', 'node_cap_cloud') then 1000
    when p_key in ('attach_mb_total', 'attach_mb_ai') then 102400
    when p_key = 'attach_keep_days' then 3650
    when p_key = 'partner_cap' then 100000
  end;
begin
  if v_max is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_value is not null and p_value not between 1 and v_max then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null then
    if p_value is null then
      if p_key <> 'partner_cap' then
        return jsonb_build_object('error', 'bad_request');
      end if;
      delete from relay.site_limits where key = p_key;
    else
      insert into relay.site_limits (key, value) values (p_key, p_value)
        on conflict (key) do update set value = excluded.value;
    end if;
  elsif p_value is null then
    delete from relay.account_limits where user_id = p_user and key = p_key;
  else
    insert into relay.account_limits (user_id, key, value) values (p_user, p_key, p_value)
      on conflict (user_id, key) do update set value = excluded.value;
  end if;
  insert into relay.account_events (user_id, event, node, detail)
    values (p_user, 'limit_set', null, jsonb_build_object('key', p_key, 'value', p_value, 'scope', case when p_user is null then 'site' else 'account' end));
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_limit_set(text, integer, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_limit_set(text, integer, uuid) to service_role;

commit;
