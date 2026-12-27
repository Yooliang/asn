begin;

set local lock_timeout = '5s';

alter table relay.launches add column if not exists client_id uuid;
create unique index if not exists launches_client_uidx on relay.launches (tenant_id, client_id) where client_id is not null;
alter table relay.partner_ops add column if not exists client_id uuid;
create unique index if not exists partner_ops_client_uidx on relay.partner_ops (tenant_id, client_id) where client_id is not null;

drop function if exists public.asn_relay_launch(text, text, text, text, text, text, uuid, text, text, text);
CREATE OR REPLACE FUNCTION public.asn_relay_launch(p_actor text, p_node text, p_profile text, p_name text, p_cwd text, p_first text, p_signed_user uuid, p_pi_provider text, p_pi_model text, p_model text, p_client_id uuid DEFAULT NULL::uuid)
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
  v_old relay.launches%rowtype;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  update relay.launches set status = 'failed', detail = '那台電腦兩分鐘內沒有回應，可能沒開機，或 ASN 沒有開著', done_at = now()
    where node = p_node and tenant_id is not distinct from v_t and status = 'pending' and created_at <= now() - interval '2 minutes';
  if p_client_id is not null then
    update relay.launches set client_id = null
      where tenant_id = v_t and client_id = p_client_id and status = 'failed' and taken_at is null;
    select * into v_old from relay.launches where tenant_id = v_t and client_id = p_client_id;
    if found then
      if v_old.node is distinct from p_node or v_old.name is distinct from p_name then
        return jsonb_build_object('error', 'bad_request');
      end if;
      return jsonb_build_object('id', v_old.id, 'bell_topic', (select bell_topic from relay.nodes where id = v_old.node))
        || case when v_old.partner_id is null then '{}'::jsonb else jsonb_build_object('partner_id', v_old.partner_id) end;
    end if;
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
  insert into relay.launches (requested_by, node, profile, name, cwd, first_message, tenant_id, pi_provider, pi_model, model, partner_id, client_id)
    values (p_actor, p_node, p_profile, p_name, p_cwd, nullif(p_first, ''), v_t, p_pi_provider, p_pi_model, p_model, v_pid, p_client_id)
    on conflict (tenant_id, client_id) where client_id is not null do nothing
    returning id into v_id;
  if v_id is null then
    select id, partner_id into v_id, v_pid from relay.launches where tenant_id = v_t and client_id = p_client_id;
  end if;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic)
    || case when v_pid is null then '{}'::jsonb else jsonb_build_object('partner_id', v_pid) end;
end;
$function$;
revoke all on function public.asn_relay_launch(text, text, text, text, text, text, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_launch(text, text, text, text, text, text, uuid, text, text, text, uuid) to service_role;

drop function if exists public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.asn_relay_partner_op(p_actor text, p_signed_user uuid, p_node text, p_name text, p_op text, p_new_name text, p_model text, p_note text, p_partner_id text DEFAULT NULL::text, p_client_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_l jsonb;
  v_topic text;
  v_id uuid;
  v_sid text;
  v_engine text;
  v_online boolean;
  v_name text := p_name;
  v_pid text;
  v_old relay.partner_ops%rowtype;
begin
  if p_op is null or p_op not in ('info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove')
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (v_name is null or char_length(v_name) not between 1 and 80)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_op = 'rename' and not public.asn_relay_launch_name_ok(p_new_name) then
    return jsonb_build_object('error', 'bad_name');
  end if;
  if p_op = 'model' and (p_model is null or p_model is not null and not relay.valid_model_id(p_model)) then
    return jsonb_build_object('error', 'bad_model');
  end if;
  if p_op = 'handover' and p_note is not null and char_length(p_note) > 1000 then
    return jsonb_build_object('error', 'bad_note');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  update relay.partner_ops set status = 'failed', detail = 'expired', done_at = now()
    where node = p_node and tenant_id is not distinct from v_t and status = 'pending' and created_at <= now() - interval '2 minutes';
  if p_client_id is not null then
    update relay.partner_ops set client_id = null
      where tenant_id = v_t and client_id = p_client_id and status = 'failed' and taken_at is null;
    select * into v_old from relay.partner_ops where tenant_id = v_t and client_id = p_client_id;
    if found then
      if v_old.node is distinct from p_node or v_old.op is distinct from p_op then
        return jsonb_build_object('error', 'bad_request');
      end if;
      return jsonb_build_object('id', v_old.id, 'bell_topic', (select bell_topic from relay.nodes where id = v_old.node));
    end if;
  end if;
  select launcher, bell_topic into v_l, v_topic from relay.nodes
    where id = p_node and status = 'active' and tenant_id is not distinct from v_t
      and public.asn_user_owns_node(p_signed_user, p_node);
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_partner_id is not null then
    select p.partner_id, p.current_name, p.current_session, p.engine into v_pid, v_name, v_sid, v_engine from relay.partners p
      where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    if v_name is null and p_op = 'resume' then
      select n.name into v_name from relay.partner_names n
        where n.partner_id = v_pid and n.renamed_at > now() - interval '7 days'
        order by n.renamed_at desc, n.name limit 1;
      if relay.partner_resolve(p_node, v_name, true) is not null then
        return jsonb_build_object('error', 'name_taken');
      end if;
    end if;
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  if p_op = 'resume' then
    if public.asn_relay_is_reserved_name(v_name) then
      return jsonb_build_object('error', 'protected');
    end if;
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(v_name) and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'already_online');
    end if;
    if p_partner_id is null then
      v_pid := relay.partner_resolve(p_node, v_name);
      select p.partner_id, p.current_session, p.engine into v_pid, v_sid, v_engine from relay.partners p
        where p.partner_id = v_pid and p.tenant_id is not distinct from v_t;
      if not found then
        return jsonb_build_object('error', 'not_found');
      end if;
    end if;
    if v_engine is not null and v_engine not in ('claude', 'pi') then
      return jsonb_build_object('error', 'not_claude');
    end if;
    if v_sid is null then
      return jsonb_build_object('error', 'no_session');
    end if;
    if v_l is null then
      return jsonb_build_object('error', 'no_launcher');
    end if;
    v_online := relay.node_online(p_node);
    if not coalesce(v_online, false) then
      return jsonb_build_object('error', 'device_offline');
    end if;
  else
    if not exists (select 1 from relay.roster where node = p_node and name = v_name and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'not_found');
    end if;
    if exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') or public.asn_relay_is_reserved_name(v_name) then
      return jsonb_build_object('error', 'protected');
    end if;
    if p_op <> 'info' and v_l is null then
      return jsonb_build_object('error', 'no_launcher');
    end if;
    if p_partner_id is null then
      v_pid := relay.partner_resolve(p_node, v_name, true);
      select p.partner_id into v_pid from relay.partners p
        where p.partner_id = v_pid and p.tenant_id is not distinct from v_t;
    end if;
  end if;
  if p_op = 'rename' then
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_new_name) and seen_at > now() - relay.online_window())
       or exists (select 1 from relay.partner_ops where node = p_node and op = 'rename' and lower(new_name) = lower(p_new_name)
                  and (status in ('pending', 'taken') and created_at > now() - interval '10 minutes'
                       or status in ('ok', 'unconfirmed') and done_at > now() - interval '3 minutes')) then
      return jsonb_build_object('error', 'name_taken');
    end if;
  end if;
  if exists (select 1 from relay.partner_ops where node = p_node and (lower(name) = lower(v_name) or partner_id = p_partner_id)
             and status in ('pending', 'taken')
             and not (p_op = 'close' and op = 'handover')
             and created_at > now() - case when op = 'handover' then interval '20 minutes' else interval '10 minutes' end) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.partner_ops where node = p_node and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.partner_ops (tenant_id, requested_by, node, name, op, session_id, new_name, model, note, partner_id, client_id)
    values (v_t, p_actor, p_node, v_name, p_op,
            case when p_op = 'resume' then v_sid end,
            case when p_op = 'rename' then p_new_name end,
            case when p_op = 'model' then p_model end,
            case when p_op = 'handover' then nullif(p_note, '') end,
            v_pid, p_client_id)
    on conflict (tenant_id, client_id) where client_id is not null do nothing
    returning id into v_id;
  if v_id is null then
    select id into v_id from relay.partner_ops where tenant_id = v_t and client_id = p_client_id;
  end if;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;
revoke all on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_launch_pending(p_node text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_out jsonb;
begin
  update relay.launches set status = 'failed', detail = '那台電腦兩分鐘內沒有回應，可能沒開機，或 ASN 沒有開著', done_at = now()
    where node = p_node and status = 'pending' and created_at <= now() - interval '2 minutes';
  with t as (
    update relay.launches set status = 'taken', taken_at = now()
      where node = p_node and status = 'pending'
      returning id, requested_by, profile, name, cwd, first_message, created_at, pi_provider, pi_model, model, partner_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'requested_by', t.requested_by, 'profile', t.profile, 'name', t.name, 'cwd', t.cwd,
      'first_message', t.first_message, 'created_at', t.created_at, 'pi_provider', t.pi_provider, 'pi_model', t.pi_model,
      'model', t.model) || case when t.partner_id is null then '{}'::jsonb else jsonb_build_object('partner_id', t.partner_id) end
      order by t.created_at), '[]'::jsonb)
    into v_out from t;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_launch_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_launch_pending(text) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_launchers(p_actor text, p_ids uuid[], p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_mach jsonb; v_recent jsonb; v_t uuid;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'node', n.id, 'name', n.name, 'machine', n.machine, 'launcher', n.launcher, 'launcher_at', n.launcher_at,
      'platform', n.platform, 'launch_closed_reason', n.launch_closed_reason,
      'caps', case when n.caps_at > now() - relay.online_window() * 4
                    and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()) then n.caps end,
      'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)
    into v_mach from relay.nodes n
    where n.status = 'active' and (n.launcher is not null or n.platform is not null or n.launch_closed_reason is not null)
      and n.tenant_id is not distinct from v_t;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'node', l.node, 'profile', l.profile, 'name', l.name, 'cwd', l.cwd,
      'status', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes' then 'failed' else l.status end,
      'detail', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes'
                     then '那台電腦兩分鐘內沒有回應，可能沒開機，或 ASN 沒有開著' else l.detail end,
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used, 'stuck_code', case when l.status = 'unconfirmed' then l.stuck_code end,
      'cancel_status', l.cancel_status, 'cancel_outcome', l.cancel_outcome, 'cancel_detail', l.cancel_detail) order by l.created_at desc), '[]'::jsonb)
    into v_recent from (
      select * from relay.launches
      where tenant_id is not distinct from v_t
        and ((p_ids is null and created_at > now() - interval '7 days') or id = any(p_ids))
      order by created_at desc limit 30
    ) l;
  return jsonb_build_object('machines', v_mach, 'launches', v_recent);
end;
$function$;
revoke all on function public.asn_relay_launchers(text, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_launchers(text, uuid[], uuid) to service_role;

commit;
