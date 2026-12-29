begin;

alter table relay.asn_presence add column if not exists live_until timestamptz;

create or replace function relay.presence_live(p_updated_at timestamptz, p_live_until timestamptz)
 returns boolean
 language sql
 stable
as $function$
  select coalesce(p_live_until, p_updated_at + relay.online_window()) > now()
$function$;
revoke all on function relay.presence_live(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function relay.presence_live(timestamptz, timestamptz) to service_role;

create or replace function relay.roster_live(p_node text, p_seen_at timestamptz)
 returns boolean
 language sql
 stable
as $function$
  select p_seen_at > now() - relay.online_window()
      or exists (select 1 from relay.asn_presence p
                  where p.node = p_node and p.live_until > now()
                    and p_seen_at > now() - (p.live_until - p.updated_at))
$function$;
revoke all on function relay.roster_live(text, timestamptz) from public, anon, authenticated;
grant execute on function relay.roster_live(text, timestamptz) to service_role;

create or replace function relay.bell_reachable(p_node text, p_last_seen_at timestamptz)
 returns boolean
 language sql
 stable
as $function$
  select p_last_seen_at > now() - interval '10 minutes'
      or exists (select 1 from relay.asn_presence p where p.node = p_node and p.live_until > now())
$function$;
revoke all on function relay.bell_reachable(text, timestamptz) from public, anon, authenticated;
grant execute on function relay.bell_reachable(text, timestamptz) to service_role;

CREATE OR REPLACE FUNCTION public.asn_relay_acct_list(p_actor text, p_node text, p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_a jsonb;
  v_at timestamptz;
  v_online boolean;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select accounts, updated_at into v_a, v_at from relay.asn_accounts where node = p_node;
  select exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until)) into v_online;
  return jsonb_build_object('node', p_node, 'accounts', coalesce(v_a, '[]'::jsonb), 'reported_at', v_at, 'asn_online', v_online);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_acct_switch(p_actor text, p_node text, p_vendor text, p_email text, p_signed_user uuid DEFAULT NULL::uuid, p_client_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_topic text;
  v_id uuid;
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_actor);
  v_old relay.account_switches%rowtype;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or v_signed);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_acct_expire();
  if p_client_id is not null then
    update relay.account_switches set client_id = null
      where tenant_id = v_t and client_id = p_client_id and status = 'failed' and taken_at is null;
    select * into v_old from relay.account_switches where tenant_id = v_t and client_id = p_client_id;
    if found then
      if (v_old.requested_by, v_old.node, v_old.vendor, v_old.email) is distinct from (p_actor, p_node, p_vendor, p_email) then
        return jsonb_build_object('error', 'bad_request');
      end if;
      return jsonb_build_object('id', v_old.id, 'bell_topic', (select bell_topic from relay.nodes where id = v_old.node));
    end if;
  end if;
  select bell_topic into v_topic from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t;
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_vendor is null or p_vendor not in ('claude', 'grok') then
    return jsonb_build_object('error', 'bad_vendor');
  end if;
  if not public.asn_relay_acct_email_ok(p_email) then
    return jsonb_build_object('error', 'bad_email');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until)) then
    return jsonb_build_object('error', 'asn_offline');
  end if;
  if not exists (select 1 from relay.asn_accounts a, jsonb_array_elements(a.accounts) e where a.node = p_node and e->>'vendor' = p_vendor and e->>'email' = p_email) then
    return jsonb_build_object('error', 'unknown_account');
  end if;
  select id into v_id from relay.account_switches
    where node = p_node and requested_by = p_actor and vendor = p_vendor and email = p_email and status in ('pending', 'taken')
    order by created_at desc limit 1;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
  end if;
  if exists (select 1 from relay.account_switches where node = p_node and status in ('pending', 'taken')) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.account_switches where node = p_node and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.account_switches (tenant_id, requested_by, node, vendor, email, signed, client_id)
    values (v_t, p_actor, p_node, p_vendor, p_email, v_signed, p_client_id)
    on conflict (tenant_id, client_id) where client_id is not null do nothing
    returning id into v_id;
  if v_id is null then
    select id into v_id from relay.account_switches
      where tenant_id = v_t and client_id = p_client_id and requested_by = p_actor and node = p_node and vendor = p_vendor and email = p_email;
    if not found then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end if;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;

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
  v_was_online boolean := false;
  v_old_status text;
  v_old_psm text;
  v_old_version text;
  v_old_kind text;
  v_old_update text;
  v_changed boolean;
  v_struct boolean;
  v_bell jsonb := jsonb_build_object('topics', '[]'::jsonb);
  v_out jsonb;
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  select a.status, a.psm, a.version, a.kind, a.update_state, relay.presence_live(a.updated_at, a.live_until)
    into v_old_status, v_old_psm, v_old_version, v_old_kind, v_old_update, v_was_online
    from relay.asn_presence a where a.node = p_node and a.window_name = v_window;
  v_was_online := coalesce(v_was_online, false);
  if p_status = 'offline' then
    update relay.asn_presence set version = case when p_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$' then p_version else version end,
      fg_at = null,
      live_until = null,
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
         where node = p_node and not relay.presence_live(updated_at, live_until)
         order by updated_at asc
         limit greatest((select count(*)::int from relay.asn_presence where node = p_node) - 19, 0));
      if (select count(*) from relay.asn_presence where node = p_node) >= 20 then
        return jsonb_build_object('error', 'too_many');
      end if;
    end if;
    insert into relay.asn_presence (node, window_name, version, status, psm, updated_at, fg_at, kind, update_state)
      values (p_node, v_window, p_version, p_status, v_psm, now(), case when p_foreground is false then null else now() end,
              case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end,
              case when p_update_state in ('current', 'available', 'failed') then p_update_state end)
    on conflict (node, window_name) do update
      set version = excluded.version, status = excluded.status, psm = excluded.psm, updated_at = excluded.updated_at, fg_at = excluded.fg_at,
          kind = excluded.kind, update_state = excluded.update_state, live_until = null;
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
  if p_status = 'offline' then
    v_struct := v_was_online;
    v_changed := v_was_online;
  else
    v_changed := not v_was_online or v_old_version is distinct from p_version
      or v_old_status is distinct from p_status or v_old_psm is distinct from v_psm
      or v_old_kind is distinct from (case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end)
      or v_old_update is distinct from (case when p_update_state in ('current', 'available', 'failed') then p_update_state end);
    v_struct := v_changed;
  end if;
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    v_bell := relay.roster_bell(p_node, v_changed, v_struct);
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'presence 名單鈴失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  v_out := jsonb_build_object('ok', true, 'bell_topics', coalesce(v_bell->'topics', '[]'::jsonb));
  if v_changed and v_bell ? 'due_ms' then
    v_out := v_out || jsonb_build_object('bell_due_ms', v_bell->'due_ms');
  end if;
  return v_out || relay.dm_state(p_node);
end;
$function$;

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
      if v_old.node is distinct from p_node then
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
  if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_name) and relay.roster_live(node, seen_at))
     or exists (select 1 from relay.launches where node = p_node and lower(name) = lower(p_name)
                and (status in ('pending', 'taken') and created_at > now() - interval '5 minutes'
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
                    and exists (select 1 from relay.asn_presence p where p.node = n.id and relay.presence_live(p.updated_at, p.live_until)) then n.caps end,
      'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)
    into v_mach from relay.nodes n
    where n.status = 'active' and (n.launcher is not null or n.platform is not null or n.launch_closed_reason is not null)
      and n.tenant_id is not distinct from v_t;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'node', l.node, 'profile', l.profile, 'name', l.name, 'cwd', l.cwd,
      'status', case when l.over is null then l.status else 'failed' end, 'detail', coalesce(l.over, l.detail),
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used, 'stuck_code', case when l.status = 'unconfirmed' then l.stuck_code end,
      'cancel_status', l.cancel_status, 'cancel_outcome', l.cancel_outcome, 'cancel_detail', l.cancel_detail) order by l.created_at desc), '[]'::jsonb)
    into v_recent from (
      select x.*, case when x.status = 'pending' and x.created_at <= now() - interval '2 minutes' then '那台電腦兩分鐘內沒有回應，可能沒開機，或 ASN 沒有開著'
                       when x.status = 'taken' and x.created_at <= now() - interval '5 minutes' then '那台電腦收到了，但一直沒有回報結果。請看一下名單，沒有開出來再開一次' end as over
      from relay.launches x
      where tenant_id is not distinct from v_t
        and ((p_ids is null and created_at > now() - interval '7 days') or id = any(p_ids))
      order by created_at desc limit 30
    ) l;
  return jsonb_build_object('machines', v_mach, 'launches', v_recent);
end;
$function$;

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
      where r.node = n.id and relay.roster_live(r.node, r.seen_at)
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
        where r.node = n.id and not relay.roster_live(r.node, r.seen_at) and r.seen_at > now() - interval '30 days'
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
      from relay.asn_presence p where p.node = n.id and relay.presence_live(p.updated_at, p.live_until)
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

create or replace function public.asn_relay_partner_archive(p_actor text, p_signed_user uuid, p_node text, p_name text, p_partner_id text, p_archived boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_key text;
  v_name text := p_name;
  v_offline boolean;
begin
  if p_archived is null or p_node is null
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (v_name is null or char_length(v_name) not between 1 and 80)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t
                   and public.asn_user_owns_node(p_signed_user, p_node)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_partner_id is not null then
    select coalesce(p.current_name, (select n.name from relay.partner_names n where n.partner_id = p.partner_id order by n.renamed_at desc limit 1))
      into v_name from relay.partners p
      where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t;
    if not found or v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_key := p_partner_id;
  else
    v_key := relay.partner_resolve(p_node, v_name, true);
    select p.partner_id into v_key from relay.partners p
      where p.partner_id = v_key and p.tenant_id is not distinct from v_t;
    if v_key is null then
      v_key := 'n:' || p_node || '/' || v_name;
    end if;
  end if;
  if public.asn_relay_is_reserved_name(v_name) or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then
    return jsonb_build_object('error', 'protected');
  end if;
  if not p_archived then
    delete from relay.partner_archives where tenant_id is not distinct from v_t
      and (key = v_key
           or (key = 'n:' || p_node || '/' || v_name and coalesce(relay.partner_resolve(p_node, v_name, true), v_key) = v_key)
           or exists (select 1 from relay.partner_names n where n.partner_id = v_key
                        and key = 'n:' || p_node || '/' || n.name
                        and coalesce(relay.partner_resolve(p_node, n.name, true), v_key) = v_key));
    return jsonb_build_object('ok', true, 'archived', false);
  end if;
  if p_partner_id is null and not exists (select 1 from relay.roster where node = p_node and name = v_name) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if (select count(*) from relay.partner_archives where tenant_id is not distinct from v_t) >= 500
     and not exists (select 1 from relay.partner_archives where tenant_id is not distinct from v_t and key = v_key) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_offline := not exists (select 1 from relay.roster where node = p_node and name = v_name and relay.roster_live(node, seen_at));
  insert into relay.partner_archives (tenant_id, key, node, name, was_offline, archived_by)
    values (v_t, v_key, p_node, v_name, v_offline, p_actor)
    on conflict (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key)
    do update set was_offline = excluded.was_offline, archived_by = excluded.archived_by, archived_at = now(), name = excluded.name;
  return jsonb_build_object('ok', true, 'archived', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_partner_list(p_user uuid, p_caller text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant uuid;
  v_out jsonb;
begin
  if not public.asn_user_owns_node(p_user, p_caller) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_caller;
  select coalesce(jsonb_agg(x.j order by x.updated_at desc, x.pid), '[]'::jsonb) into v_out from (
    select q.pid, q.updated_at, jsonb_build_object(
        'partner_id', q.pid, 'name', q.name, 'node', q.node, 'device', q.device, 'engine', q.engine,
        'live', q.live, 'updated_at', q.updated_at) as j
    from (
      select p.partner_id as pid, p.updated_at, p.node, p.engine,
             coalesce(p.current_name, (select n.name from relay.partner_names n where n.partner_id = p.partner_id
                                         order by n.renamed_at desc limit 1)) as name,
             (select nd.name from relay.nodes nd where nd.id = p.node) as device,
             (p.current_name is not null and exists (
                select 1 from relay.roster r where r.node = p.node and r.name = p.current_name
                  and relay.roster_live(r.node, r.seen_at))) as live
      from relay.partners p where p.tenant_id = v_tenant
      order by p.updated_at desc, p.partner_id limit 100
    ) q where q.name is not null
  ) x;
  return jsonb_build_object('partners', v_out);
end;
$function$;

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
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(v_name) and relay.roster_live(node, seen_at)) then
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
    if not exists (select 1 from relay.roster where node = p_node and name = v_name and relay.roster_live(node, seen_at)) then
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
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_new_name) and relay.roster_live(node, seen_at))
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
       select 1 from relay.roster r where r.node = v_p.node and r.name = v_p.current_name and relay.roster_live(r.node, r.seen_at)) then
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
  if to_regprocedure('relay.pair_reident(text, text)') is not null then
    perform relay.pair_reident('p:' || v_n.partner_id, 'p:' || v_p.partner_id);
  end if;
  perform 1 from relay.rooms r where r.id in (
      select m.room_id from relay.room_members m where m.partner_id in (v_p.partner_id, v_n.partner_id)
      union select m.room_id from relay.room_members m where m.partner_id is null and position('~' in m.member) > 1
        and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id)
      union select l.room_id from relay.room_card_log l where l.ai_partner = v_n.partner_id
      union select q.room_id from relay.room_card_requests q where q.ai_partner = v_n.partner_id)
    order by r.id for update;
  update relay.room_members m set partner_id = relay.room_member_partner(m.member)
   where m.partner_id is null and position('~' in m.member) > 1
     and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id);
  perform 1 from relay.ai_cards c
   where c.ai_partner in (v_p.partner_id, v_n.partner_id)
     and c.user_id in (select o.user_id from relay.ai_cards o where o.ai_partner = v_n.partner_id)
   order by c.ai_partner, c.user_id for update;
  update relay.room_members set partner_id = v_p.partner_id where partner_id = v_n.partner_id and member not like '~%';
  update relay.ai_cards c
     set ask_cards = greatest(c.ask_cards, o.ask_cards), exec_cards = greatest(c.exec_cards, o.exec_cards), updated_at = now()
    from relay.ai_cards o
   where c.ai_partner = v_p.partner_id and o.ai_partner = v_n.partner_id and o.user_id = c.user_id;
  delete from relay.ai_cards o
   where o.ai_partner = v_n.partner_id
     and exists (select 1 from relay.ai_cards c where c.ai_partner = v_p.partner_id and c.user_id = o.user_id);
  update relay.ai_cards set ai_partner = v_p.partner_id where ai_partner = v_n.partner_id;
  update relay.room_card_log l set ai_partner = v_p.partner_id
   where l.ai_partner = v_n.partner_id
     and not exists (select 1 from relay.room_card_log k
                      where k.ai_partner = v_p.partner_id and k.action = l.action and l.action in ('use', 'short', 'refund')
                        and k.room_id = l.room_id and k.seq = l.seq and (l.action <> 'use' or k.card = l.card));
  update relay.room_card_requests q set status = 'cancelled', decided_at = coalesce(q.decided_at, now())
   where q.ai_partner = v_n.partner_id and q.status = 'pending'
     and exists (select 1 from relay.room_card_requests k where k.ai_partner = v_p.partner_id and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_card_requests q set ai_partner = v_p.partner_id
   where q.ai_partner = v_n.partner_id
     and not exists (select 1 from relay.room_card_requests k where k.ai_partner = v_p.partner_id and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_wakes set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
  delete from relay.partners where partner_id = v_n.partner_id;

  if v_p.current_name is not null and v_p.node = p_node and v_p.current_name <> p_name then
    insert into relay.partner_names (partner_id, name) values (v_p.partner_id, v_p.current_name);
  end if;
  update relay.partners
    set node = p_node, tenant_id = v_n.tenant_id, current_name = p_name, current_session = v_n.current_session,
        engine = coalesce(v_n.engine, engine), model = coalesce(v_n.model, model), updated_at = now()
    where partner_id = v_p.partner_id;
  perform relay.partner_rooms_rekey(v_p.partner_id);
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user, v_n.partner_id);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_send_core(p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid, p_expects_reply boolean DEFAULT NULL::boolean, p_signed_user uuid DEFAULT NULL::uuid, p_as_person boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_topic text;
  v_id uuid;
  v_recent int;
  v_tenant uuid;
  v_to text := p_to_node;
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_from_node);
  v_owner uuid;
  v_alias text;
  v_person boolean := false;
  v_from_agent text := p_from_agent;
  v_person_user uuid := null;
  v_targets jsonb;
  v_phones jsonb;
  v_t jsonb;
  v_bells text[] := array[]::text[];
  v_head uuid;
  v_n int := 0;
begin
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_from_node;
  select owner_user into v_owner from relay.tenants where id = v_tenant;
  v_alias := public.asn_person_alias(v_owner);
  if p_to_node = 'XISU' and not exists (select 1 from relay.nodes where id = 'XISU')
     and (p_to_agent is null or p_to_agent = '' or p_to_agent ~ '^u:[0-9a-f]{12}$') then
    if v_alias is null then
      return jsonb_build_object('error', 'unknown_to_node');
    end if;
    p_to_node := v_alias;
  end if;

  if p_to_node ~ '^u:[0-9a-f]{12}$' then
    if v_alias is null or p_to_node <> v_alias then
      return jsonb_build_object('error', 'unknown_to_node');
    end if;
    p_to_agent := v_alias;
    select coalesce(
        (select t.character_node from relay.tenants t where t.id = v_tenant),
        (select o.id from relay.nodes o where o.tenant_id = v_tenant and o.role = 'owner' and o.status = 'active' limit 1),
        (select n.id from relay.nodes n where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner and coalesce(n.kind, '') <> 'web' order by n.created_at limit 1))
      into v_to;
  end if;

  if v_alias is not null and v_owner is not null
     and (p_to_agent is null or p_to_agent = '' or p_to_agent = v_alias)
     and v_to is distinct from p_from_node
     and exists (
       select 1 from relay.nodes rn
       where rn.id = v_to and rn.tenant_id = v_tenant and rn.status = 'active'
         and (rn.role = 'owner' or rn.id = (select t.character_node from relay.tenants t where t.id = v_tenant)))
     and not exists (
       select 1 from relay.asn_presence ap
       where ap.node = v_to and relay.presence_live(ap.updated_at, ap.live_until)) then
    p_to_agent := v_alias;
  end if;

  if coalesce(p_as_person, false) and v_signed and v_owner is not null and p_signed_user = v_owner
     and p_to_agent is distinct from v_alias
     and not exists (select 1 from relay.asn_presence ap where ap.node = v_to and ap.window_name = p_to_agent
       and coalesce(ap.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse')) then
    v_person := true;
    v_from_agent := v_alias;
    v_person_user := v_owner;
  end if;

  select count(distinct coalesce(fanout_id, id)) into v_recent from relay.messages
    where from_node = p_from_node and created_at > now() - interval '1 minute';

  if p_reply_to is not null and not exists (
    select 1 from relay.messages where id = p_reply_to and tenant_id is not distinct from v_tenant
  ) then
    p_reply_to := null;
  end if;

  if not v_person and v_owner is not null and p_to_agent = v_alias then
    if v_recent >= 30 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'agent', t.window_name, 'bell', t.bell_topic)
             order by t.is_first desc, t.updated_at desc, t.node, t.window_name), '[]'::jsonb)
      into v_targets
      from (
        select p.node, p.window_name, n.bell_topic, p.updated_at, (p.node = v_to) as is_first
        from relay.asn_presence p join relay.nodes n on n.id = p.node
        where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner
          and coalesce(n.kind, '') <> 'web'
          and n.created_via is distinct from 'cloud-invite'
          and coalesce(p.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')
          and relay.presence_live(p.updated_at, p.live_until)
        order by (p.node = v_to) desc, p.updated_at desc, p.node, p.window_name
        limit 10
      ) t;
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'agent', t.window_name, 'bell', t.bell_topic) order by t.node), '[]'::jsonb)
      into v_phones
      from (
        select distinct on (p.node) p.node, p.window_name, n.bell_topic
        from relay.asn_presence p join relay.nodes n on n.id = p.node
        where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner
          and n.platform in ('android', 'ios')
          and p.updated_at > now() - interval '30 days'
          and not exists (select 1 from relay.asn_presence q where q.node = p.node and relay.presence_live(q.updated_at, q.live_until))
          and (select count(*) from (select 1 from relay.messages m where m.to_node = p.node and m.acked_at is null and m.to_agent is distinct from v_alias limit 100) c) < 100
        order by p.node, p.updated_at desc
        limit 5
      ) t;
    if jsonb_array_length(v_targets) = 0 then
      select n.bell_topic, n.id into v_topic, v_to
        from relay.nodes n
        where n.tenant_id = v_tenant and n.status = 'active' and coalesce(n.kind, '') <> 'web'
          and n.created_via is distinct from 'cloud-invite'
          and (n.id = v_to or n.owner_user = v_owner)
        order by
          case
            when exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and relay.presence_live(np.updated_at, np.live_until))
              and not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and relay.presence_live(gp.updated_at, gp.live_until)) then 1
            when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and not exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and relay.presence_live(np.updated_at, np.live_until)) then 2
            when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and relay.presence_live(np.updated_at, np.live_until)) then 3
            else 0
          end,
          (n.id = v_to) desc,
          (select max(gp.updated_at) from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')) desc nulls last,
          n.created_at
        limit 1;
      if v_topic is null then
        return jsonb_build_object('error', 'unknown_to_node');
      end if;
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user)
        values (p_from_node, v_from_agent, v_to, p_to_agent, p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner)
        returning id into v_id;
      v_bells := array[v_topic];
      for v_t in select value from jsonb_array_elements(v_phones) loop
        update relay.messages set fanout_id = v_id where id = v_id and fanout_id is null;
        insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
          values (p_from_node, v_from_agent, v_t->>'node', v_t->>'agent', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_id);
        if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
      end loop;
      for v_t in select value from jsonb_array_elements(relay.web_lane_targets(v_tenant, v_owner, p_from_node)) loop
        update relay.messages set fanout_id = v_id where id = v_id and fanout_id is null;
        insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
          values (p_from_node, v_from_agent, v_t->>'node', 'web', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_id);
        if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
      end loop;
      return jsonb_build_object('id', v_id, 'bell_topic', v_topic, 'bell_topics', to_jsonb(v_bells), 'fanout', 0);
    end if;
    v_targets := v_targets || v_phones;
    for v_t in select value from jsonb_array_elements(v_targets) loop
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
        values (p_from_node, v_from_agent, v_t->>'node', v_t->>'agent', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_head)
        returning id into v_id;
      if v_head is null then
        v_head := v_id;
        update relay.messages set fanout_id = v_head where id = v_head;
      end if;
      v_n := v_n + 1;
      if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
    end loop;
    for v_t in select value from jsonb_array_elements(relay.web_lane_targets(v_tenant, v_owner, p_from_node)) loop
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
        values (p_from_node, v_from_agent, v_t->>'node', 'web', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_head);
      if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
    end loop;
    return jsonb_build_object('id', v_head, 'bell_topic', v_bells[1], 'bell_topics', to_jsonb(v_bells), 'fanout', v_n);
  end if;

  select bell_topic into v_topic from relay.nodes
    where id = v_to and status = 'active' and tenant_id is not distinct from v_tenant;
  if v_topic is null then
    return jsonb_build_object('error', 'unknown_to_node');
  end if;
  if v_recent >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user)
    values (p_from_node, v_from_agent, v_to, p_to_agent, p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_person_user)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_setup_request(p_user uuid, p_node text, p_kind text DEFAULT 'claude'::text, p_payload text DEFAULT NULL::text, p_sig text DEFAULT NULL::text, p_p_node text DEFAULT NULL::text, p_mode text DEFAULT 'install'::text, p_requester_phone text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_r relay.setup_requests%rowtype;
  v_j jsonb;
  v_rid text;
  v_exp numeric;
  v_device boolean := coalesce(p_kind in ('codex', 'grok'), false) or coalesce(p_kind = 'claude' and p_mode = 'relogin_phone', false);
  v_phone text;
begin
  if p_kind is null or p_kind not in ('claude', 'codex', 'agy', 'grok') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_mode is null or p_mode not in ('install', 'relogin', 'relogin_phone') or (p_mode in ('relogin', 'relogin_phone') and p_kind <> 'claude') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active' and owner_user = p_user) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if exists (select 1 from relay.nodes where id = p_node and (platform in ('android', 'ios') or coalesce(kind, '') = 'web')) then
    return jsonb_build_object('error', 'unsupported_platform');
  end if;
  if v_device then
    if p_payload is null or p_sig is null or p_p_node is null
       or char_length(p_payload) > 1024 or p_sig !~ '^[A-Za-z0-9_-]{86}$' or p_p_node !~ '^[A-Za-z0-9_-]{1,32}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.nodes where id = p_p_node and status = 'active' and owner_user = p_user)
       or not exists (select 1 from relay.device_keys where node = p_p_node) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    begin
      v_j := p_payload::jsonb;
    exception when others then
      return jsonb_build_object('error', 'bad_request');
    end;
    v_rid := v_j ->> 'rid';
    if jsonb_typeof(v_j) is distinct from 'object'
       or coalesce(v_j ->> 'v', '') not in ('asn-device-login-req-v1', 'asn-device-login-req-v2')
       or (p_mode <> 'relogin_phone' and v_j ->> 'v' = 'asn-device-login-req-v2')
       or (v_j ->> 'v' = 'asn-device-login-req-v2' and coalesce(v_j ->> 'pair_proof', '') !~ '^[0-9a-f]{64}$')
       or v_j ->> 't_node' is distinct from p_node
       or v_j ->> 'p_node' is distinct from p_p_node
       or v_j ->> 'vendor' is distinct from p_kind
       or coalesce(v_rid, '') !~ '^[A-Za-z0-9_-]{22}$'
       or coalesce(v_j ->> 'p_eph_pub', '') !~ '^[A-Za-z0-9_-]{43}$'
       or jsonb_typeof(v_j -> 'exp') is distinct from 'number' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_exp := (v_j ->> 'exp')::numeric;
    if v_exp <= extract(epoch from now()) or v_exp > extract(epoch from now()) + 960 then
      return jsonb_build_object('error', 'bad_request');
    end if;
  elsif p_payload is not null or p_sig is not null or p_p_node is not null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until)) then
    return jsonb_build_object('error', 'asn_offline');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until) and relay.setup_kind_version_ok(version, p_kind)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin' and not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until) and relay.setup_relogin_version_ok(version)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin_phone' and not relay.node_cap_fresh(p_node, 'login_phone') then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  if p_mode = 'relogin_phone' and not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until) and relay.setup_relogin_phone_version_ok(version)) then
    return jsonb_build_object('error', 'asn_outdated');
  end if;
  perform pg_advisory_xact_lock(hashtext('setup_request:' || p_user::text));
  select * into v_r from relay.setup_requests where node = p_node for update;
  if found and ((v_r.status = 'pending' and v_r.requested_at > now() - interval '10 minutes')
             or (v_r.status = 'taken' and v_r.updated_at > now() - interval '40 minutes')) then
    return jsonb_build_object('ok', true, 'already', true, 'state', v_r.status, 'kind', v_r.kind, 'mode', v_r.mode);
  end if;
  if found and v_r.status = 'failed' and v_r.updated_at > now() - interval '1 minute' then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if (select count(*) from relay.account_events where user_id = p_user and event = 'setup_requested' and at > now() - interval '1 hour') >= 6 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if v_device and exists (select 1 from relay.setup_requests where rid = v_rid) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_phone := case when p_kind = 'claude' and exists (select 1 from relay.nodes where id = p_requester_phone and status = 'active' and owner_user = p_user and platform in ('android', 'ios')) then p_requester_phone end;
  insert into relay.setup_requests (node, requested_by, kind, status, detail, replaced, requested_at, updated_at,
                                    rid, req_payload, req_sig, req_p_node, t_eph_pub, cipher, t_sig, cipher_put_at, delivered_at, expires_at, mode, requester_phone)
    values (p_node, p_user, p_kind, 'pending', null, null, now(), now(),
            case when v_device then v_rid end, case when v_device then p_payload end, case when v_device then p_sig end,
            case when v_device then p_p_node end, null, null, null, null, null,
            case when v_device then to_timestamp(v_exp) end, p_mode, v_phone)
  on conflict (node) do update
    set requested_by = excluded.requested_by, kind = excluded.kind, status = 'pending', detail = null, replaced = null,
        requested_at = excluded.requested_at, updated_at = excluded.updated_at,
        rid = excluded.rid, req_payload = excluded.req_payload, req_sig = excluded.req_sig, req_p_node = excluded.req_p_node,
        t_eph_pub = null, cipher = null, t_sig = null, cipher_put_at = null, delivered_at = null, expires_at = excluded.expires_at,
        mode = excluded.mode, requester_phone = excluded.requester_phone;
  insert into relay.account_events (user_id, event, node) values (p_user, 'setup_requested', p_node);
  return jsonb_build_object('ok', true, 'already', false, 'state', 'pending');
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_update_request(p_user uuid, p_node text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_r relay.asn_update_requests%rowtype;
begin
  if p_user is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active' and owner_user = p_user) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if exists (select 1 from relay.nodes where id = p_node and coalesce(kind, '') = 'web') then
    return jsonb_build_object('error', 'unsupported_platform');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and relay.presence_live(updated_at, live_until)) then
    return jsonb_build_object('error', 'asn_offline');
  end if;
  select * into v_r from relay.asn_update_requests where node = p_node for update;
  if found and v_r.status in ('pending', 'taken') and v_r.requested_at > now() - interval '30 minutes' then
    return jsonb_build_object('ok', true, 'already', true, 'state', v_r.status);
  end if;
  if found and v_r.status = 'failed' and v_r.updated_at > now() - interval '1 minute' then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.asn_update_requests (node, requested_by, status, from_version, detail, requested_at, updated_at)
    values (p_node, p_user, 'pending', null, null, now(), now())
  on conflict (node) do update
    set requested_by = excluded.requested_by, status = 'pending', from_version = null, detail = null,
        requested_at = excluded.requested_at, updated_at = excluded.updated_at;
  insert into relay.account_events (user_id, event, node) values (p_user, 'update_requested', p_node);
  return jsonb_build_object('ok', true, 'already', false, 'state', 'pending');
end;
$function$;

CREATE OR REPLACE FUNCTION relay.device_replace_old_nodes(p_new text)
 RETURNS TABLE(node text, label text, last_seen timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select o.id, relay.device_label(o.id), s.last_seen
    from relay.nodes n
    join relay.nodes o on o.owner_user = n.owner_user and o.tenant_id is not distinct from n.tenant_id
    join relay.tenants t on t.id = n.tenant_id and t.owner_user = n.owner_user
    cross join lateral (
      select greatest(o.last_seen_at, (select max(p.updated_at) from relay.asn_presence p where p.node = o.id)) as last_seen
    ) s
   where n.id = p_new
     and n.status = 'active'
     and n.platform is not null
     and coalesce(n.kind, '') <> 'web'
     and not coalesce(t.features -> 'device_prefs' -> 'removed' ? n.id, false)
     and o.id <> n.id
     and o.status = 'active'
     and o.platform = n.platform
     and coalesce(o.kind, '') <> 'web'
     and not coalesce(t.features -> 'device_prefs' -> 'removed' ? o.id, false)
     and s.last_seen is not null
     and s.last_seen < now() - relay.online_window()
     and not exists (select 1 from relay.asn_presence p where p.node = o.id and relay.presence_live(p.updated_at, p.live_until))
     and s.last_seen < n.created_at
   order by s.last_seen desc nulls last, o.id;
$function$;

create or replace function relay.dm_screen(p_node text, p_fresh boolean) returns text
 language sql stable security definer set search_path to ''
as $function$
  select case when n.kind = 'web' then 'web' else a.window_name end
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id and t.owner_user = n.owner_user
    left join lateral (select p.window_name, p.updated_at, p.live_until from relay.asn_presence p where p.node = n.id and p.kind is null order by p.updated_at desc, p.window_name limit 1) a on true
   where n.id = p_node and n.status = 'active' and coalesce(n.kind, '') <> 'cloud' and n.created_via is distinct from 'cloud-invite'
     and (n.kind = 'web' or not p_fresh or case when n.platform in ('android', 'ios') then a.updated_at > now() - interval '30 days' else relay.presence_live(a.updated_at, a.live_until) end)
$function$;

create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}'::jsonb)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_vendor text;
  v_state text;
  v_account text;
begin
  if p_partner is null then
    return null;
  end if;
  select case when n.status = 'active' and n.owner_user is not null and public.asn_user_owns_node(n.owner_user, n.id) then n.owner_user end,
         case when n.kind = 'cloud' then case when p.engine = 'muse' then 'muse' else 'cloud' end
              when p.engine is null or p.engine = 'claude' then 'claude'
              when p.engine = 'pi' then 'pi'
              else 'auto' end,
         case when r.name is null then 'offline'
              when r.status in ('busy', 'background') then 'busy'
              when r.status in ('away', 'awaiting', 'waiting', 'waiting_user') then 'waiting'
              when r.status in ('idle', 'online', 'scheduled') then 'idle' end
    into v_owner, v_vendor, v_state
    from relay.partners p join relay.nodes n on n.id = p.node
    left join relay.roster r on r.node = p.node and r.name = p.current_name and relay.roster_live(r.node, r.seen_at)
   where p.partner_id = p_partner;
  if not found then
    return null;
  end if;
  v_account := coalesce((select jsonb_build_array(a.user_id, a.vendor, a.account)::text from relay.partner_account(p_partner) a), '');
  return jsonb_build_object('owner', v_owner, 'vendor', v_vendor, 'account', v_account,
    'side', jsonb_strip_nulls(jsonb_build_object('state', v_state)) || jsonb_build_object('quota', coalesce(p_quotas->v_account, public.asn_relay_partner_quota(p_partner))));
end;
$function$;

CREATE OR REPLACE FUNCTION relay.messages_resolve_partner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_cur text;
begin
  begin
    if new.to_partner_id is null and new.to_agent is not null then
      new.to_partner_id := relay.partner_resolve(new.to_node, new.to_agent);
    end if;
    if new.from_partner_id is null and new.from_agent is not null then
      new.from_partner_id := relay.partner_resolve(new.from_node, new.from_agent);
    end if;
    if new.to_partner_id is not null and new.to_agent is not null
       and not exists (select 1 from relay.partners p where p.node = new.to_node and p.current_name = new.to_agent)
       and not exists (select 1 from relay.roster r where r.node = new.to_node and r.name = new.to_agent
                       and relay.roster_live(r.node, r.seen_at)) then
      select p.current_name into v_cur from relay.partners p
        where p.partner_id = new.to_partner_id and p.node = new.to_node and p.current_name is not null;
      if v_cur is not null and v_cur <> new.to_agent then
        new.forwarded_from := new.to_agent;
        new.to_agent := v_cur;
      end if;
    end if;
  exception when others then
    null;
  end;
  return new;
end;
$function$;

create or replace function relay.node_cap_fresh(p_node text, p_cap text)
 returns boolean language sql stable set search_path to ''
as $function$
  select coalesce((
    select n.caps_at > now() - relay.online_window() * 4
       and exists (select 1 from relay.asn_presence p where p.node = n.id and relay.presence_live(p.updated_at, p.live_until))
       and (n.caps ->> p_cap) ~ '^([1-9]|[1-9][0-9])$'
    from relay.nodes n
    where n.id = p_node and n.status = 'active'
  ), false);
$function$;

create or replace function relay.node_online(p_node text)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select case
    when exists (select 1 from relay.asn_presence p where p.node = p_node)
      or exists (select 1 from relay.roster r where r.node = p_node)
    then exists (select 1 from relay.asn_presence p where p.node = p_node and relay.presence_live(p.updated_at, p.live_until))
      or exists (select 1 from relay.roster r where r.node = p_node and relay.roster_live(r.node, r.seen_at))
    else coalesce((select n.last_seen_at > now() - relay.online_window() from relay.nodes n where n.id = p_node), false)
  end;
$function$;

create or replace function relay.pair_wake_bells(p_identity text) returns text[]
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(distinct n.bell_topic), array[]::text[])
    from unnest(relay.dm_nodes(p_identity)) i(v) join relay.nodes n on n.id = i.v
   where p_identity not like 'u:%'
      or (coalesce(n.kind, '') <> 'cloud' and n.created_via is distinct from 'cloud-invite'
          and exists (select 1 from relay.asn_presence a where a.node = n.id and a.kind is null
                        and case when n.platform in ('android', 'ios') then a.updated_at > now() - interval '30 days' else relay.presence_live(a.updated_at, a.live_until) end))
$function$;

CREATE OR REPLACE FUNCTION relay.room_member_presence(p_member text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when p_member like '~%' then '{}'::jsonb
    when position('~' in p_member) > 0 then (
      select jsonb_strip_nulls(jsonb_build_object('online', coalesce(relay.presence_live(r.seen_at, null) or exists (select 1 from relay.asn_presence lp where lp.node = r.node and lp.live_until > now() and r.seen_at > now() - (lp.live_until - lp.updated_at)), false), 'engine', coalesce(r.engine, case when n.kind in ('claude','gpt','gemini','grok') then n.kind end),
        'provider', case when r.engine = 'pi' and position('/' in coalesce(r.model, '')) > 1 and lower(split_part(r.model, '/', 1)) ~ '^[a-z0-9._-]{1,30}$' then lower(split_part(r.model, '/', 1)) end))
      from (select 1) d
      left join relay.roster r on r.node = split_part(p_member, '~', 1) and r.name = substr(p_member, position('~' in p_member) + 1)
      left join relay.nodes n on n.id = split_part(p_member, '~', 1))
    else (
      select jsonb_strip_nulls(jsonb_build_object('online', coalesce(relay.node_online(n.id), false), 'engine', case when n.kind in ('claude','gpt','gemini','grok') then n.kind end))
      from (select 1) d left join relay.nodes n on n.id = p_member)
  end;
$function$;

create or replace function relay.room_members_view(p_room text, p_reader uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with mem as materialized (
    select m.member, m.member_ref, m.role, m.joined_at, m.joined_via, m.allow_others,
           m.left_at is null as here, least(m.first_joined_at, m.joined_at) as since,
           case when m.left_at is null then coalesce(m.partner_id, relay.room_member_partner(m.member)) end as pid,
           m.member = '~owner' or m.member like '~u:%' as human,
           split_part(m.member, '~', 1) as node,
           relay.member_tenant(m.member, r.tenant_id) as mt,
           relay.room_display_name(p_room, m.member) as name
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room
      and (m.left_at is null or m.member = '~owner' or m.member like '~u:%' or position('~' in m.member) = 0
           or lower(coalesce(nullif(btrim(m.display_name), ''), substr(m.member, position('~' in m.member) + 1))) in (
             select lower(coalesce(nullif(btrim(c.display_name), ''), substr(c.member, position('~' in c.member) + 1)))
             from relay.room_members c where c.room_id = p_room and c.left_at is null))
  ), nod as materialized (
    select n.id, n.kind, n.role, nullif(btrim(n.name), '') as name,
           case when n.id in (select h.node from mem h where h.here) then n.status = 'active' and coalesce(case
             when exists (select 1 from relay.asn_presence p where p.node = n.id and relay.presence_live(p.updated_at, p.live_until))
               then relay.node_cap_fresh(n.id, 'room_perm')
             else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end, false) end as room_perm
    from relay.nodes n
    where n.id in (select k.node from mem k)
  ), named as (
    select k.*, n.kind as nkind, n.role as nrole, n.name as nname, n.room_perm, t.owner_name,
           k.mt is not distinct from p_reader as mine,
           k.name || '（' || coalesce(t.owner_name, '?') || '）' as owned
    from mem k
    left join nod n on n.id = k.node
    left join relay.tenants t on t.id = k.mt
  ), based as (
    select k.*, case when k.human then k.name when not k.mine then k.owned
                     when k.nname is distinct from k.name then k.name || coalesce('（' || k.nname || '）', '') else k.name end as base
    from named k
  ), numbered as (
    select k.*, row_number() over (partition by k.human, lower(k.base) order by k.since, k.member)::integer as no
    from based k
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'key', case when x.mine then x.member else 'x:' || x.member_ref::text end,
      'name', x.name,
      'role', x.role,
      'kind', case when x.mine then case when x.human then 'owner' when position('~' in x.member) > 0 then 'window' else coalesce(x.nkind, 'other') end
                   when x.human then 'human' else 'ai' end,
      'member_kind', case when x.human then 'human' else 'ai' end,
      'owner_name', x.owner_name,
      'label', case when x.human then x.name else x.owned end,
      'display_label', relay.room_label_numbered(x.name, x.base, x.no, x.human),
      'allow_others', case when not x.human then x.allow_others end,
      'mine', x.mine)
    || relay.room_member_presence(x.member)
    || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb)
    || case when x.mine then jsonb_build_object('node_role', case when x.human then 'owner' else coalesce(x.nrole, 'member') end, 'joined_via', x.joined_via)
              || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid)) else '{}'::jsonb end
    || jsonb_strip_nulls(jsonb_build_object('room_perm', case when not x.human then coalesce(x.room_perm, false) end))
    order by x.joined_at, x.member), '[]'::jsonb)
  from numbered x
  where x.here;
$function$;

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
      and relay.bell_reachable(o.id, o.last_seen_at)
      and not (cardinality(v_pending) = 1 and o.id = v_pending[1])
      and (not v_skip or o.presence_ready_at is null or o.presence_ready_at <= now() - v_ready);
  update relay.roster_bells
    set rung_at = case when v_skip and jsonb_array_length(v_topics) = 0 then rung_at else now() end,
        pending_nodes = '{}', pending_structural = false
    where tenant_id = v_tenant;
  return jsonb_build_object('topics', v_topics);
end;
$function$;

create or replace function relay.web_lane_targets(p_tenant uuid, p_owner uuid, p_from text)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('node', t.id, 'bell', t.bell) order by t.id), '[]'::jsonb)
  from (
    select n.id, case when s.live then n.bell_topic end as bell
      from relay.nodes n
      cross join lateral (
        select max(p.updated_at) as at, bool_or(relay.presence_live(p.updated_at, p.live_until)) as live
          from relay.asn_presence p where p.node = n.id
      ) s
     where n.tenant_id = p_tenant and n.status = 'active' and n.owner_user = p_owner and n.kind = 'web' and n.id <> p_from
       and (s.live or (
         exists (select 1 from relay.web_sessions w
                  where w.node_id = n.id and w.signed_out_at is null
                    and w.last_seen_at >= now() - relay.web_idle_for(p_owner)
                    and w.first_seen_at >= now() - relay.web_max_age())
         and (select count(*) from (select 1 from relay.messages m where m.to_node = n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%') limit 100) c) < 100))
     order by s.live desc nulls last, s.at desc nulls last, n.id limit 10
  ) t;
$function$;

create or replace function public.asn_relay_presence_live(p_node text, p_asn_window text, p_next_within integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_live int;
begin
  if p_next_within is null or p_asn_window is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_live := least(greatest(p_next_within, 30), 600);
  update relay.asn_presence a set live_until = now() + greatest(make_interval(secs => v_live + 150), relay.online_window())
   where a.node = p_node and a.window_name = btrim(p_asn_window)
     and relay.presence_live(a.updated_at, a.live_until)
     and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active');
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'live_seconds', v_live);
end;
$function$;

revoke all on function public.asn_relay_presence_live(text, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_presence_live(text, text, integer) to service_role;

do $caps$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
  v_was constant text := 'caps_at <= now() - relay.online_window() * 3';
  v_now constant text := 'caps_at <= now() - interval ''7 minutes''';
begin
  if position(v_now in v_def) > 0 then
    return;
  end if;
  if (char_length(v_def) - char_length(replace(v_def, v_was, ''))) <> char_length(v_was) then
    raise exception '節點能力的重寫門檻和預期不同，改不了';
  end if;
  execute replace(v_def, v_was, v_now);
end
$caps$;

commit;
