begin;

create table relay.web_allows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  web_session_id uuid not null,
  device_hash text not null,
  kind text not null,
  level text not null,
  target jsonb not null,
  target_hash text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  decided_by text,
  sign_pub text,
  signature text,
  used_at timestamptz,
  end_reason text,
  constraint web_allows_kind_check check (kind in ('watch_screen','type_text','approve_code','launch_partner','host_confirm','group_ai_add','group_allow_others','group_invite_create','invitee_can_do')),
  constraint web_allows_level_check check (level in ('B','C')),
  constraint web_allows_status_check check (status in ('pending','allowed','denied','expired','cancelled','phone_offline','used')),
  constraint web_allows_hash_check check (target_hash ~ '^[0-9a-f]{64}$' and device_hash ~ '^[0-9a-f]{64}$')
);
create index web_allows_user_idx on relay.web_allows (user_id, created_at desc);
create index web_allows_device_idx on relay.web_allows (device_hash, created_at desc);
create index web_allows_session_idx on relay.web_allows (web_session_id);

create table relay.web_allow_events (
  id bigserial primary key,
  allow_id uuid not null,
  user_id uuid not null,
  kind text not null,
  event text not null,
  created_at timestamptz not null default now()
);
create index web_allow_events_allow_idx on relay.web_allow_events (allow_id, id);

alter table relay.web_allows enable row level security;
alter table relay.web_allow_events enable row level security;
revoke all on relay.web_allows, relay.web_allow_events from public, anon, authenticated;
revoke all on sequence relay.web_allow_events_id_seq from public, anon, authenticated;

create or replace function relay.web_allow_limits() returns jsonb
 language sql immutable set search_path to ''
as $function$
  select jsonb_build_object(
    'ttl_seconds', 60,
    'account_fail_max', 5, 'account_cooldown_seconds', 600,
    'browser_fail_max', 3, 'browser_cooldown_seconds', 300,
    'pending_max', 3,
    'c_level_seconds', 43200);
$function$;

create or replace function relay.web_allow_level(p_kind text) returns text
 language sql immutable set search_path to ''
as $function$
  select case p_kind
    when 'watch_screen' then 'C'
    when 'group_invite_create' then 'C'
    when 'type_text' then 'B'
    when 'approve_code' then 'B'
    when 'launch_partner' then 'B'
    when 'host_confirm' then 'B'
    when 'group_ai_add' then 'B'
    when 'group_allow_others' then 'B'
    when 'invitee_can_do' then 'B'
    else null end;
$function$;

create or replace function relay.web_allow_target_ok(p_kind text, p_target jsonb) returns boolean
 language plpgsql immutable set search_path to ''
as $function$
declare
  v_keys text[];
  v_have text[];
  v_k text;
  v_v jsonb;
begin
  if p_target is null or jsonb_typeof(p_target) <> 'object' then
    return false;
  end if;
  v_keys := case p_kind
    when 'watch_screen' then array['device', 'window']
    when 'type_text' then array['device', 'window']
    when 'launch_partner' then array['device', 'window']
    when 'approve_code' then array['code_hash']
    when 'host_confirm' then array['confirm', 'group']
    when 'invitee_can_do' then array['confirm', 'group']
    when 'group_ai_add' then array['group', 'window']
    when 'group_allow_others' then array['group', 'window']
    when 'group_invite_create' then array['group', 'recent']
    else null end;
  if v_keys is null then
    return false;
  end if;
  select coalesce(array_agg(k order by k), '{}') into v_have from jsonb_object_keys(p_target) as k;
  if v_have <> (select array_agg(x order by x) from unnest(v_keys) as x) then
    return false;
  end if;
  foreach v_k in array v_keys loop
    v_v := p_target -> v_k;
    if v_k = 'recent' then
      if jsonb_typeof(v_v) <> 'number' or (v_v #>> '{}') !~ '^[0-9]{1,2}$' then return false; end if;
    elsif v_k = 'code_hash' then
      if jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') !~ '^[0-9a-f]{64}$' then return false; end if;
    elsif v_k = 'window' then
      if jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') !~ '^[^[:cntrl:]]{1,64}$' then return false; end if;
    else
      if jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') !~ '^[A-Za-z0-9_.:-]{1,64}$' then return false; end if;
    end if;
  end loop;
  return true;
end;
$function$;

create or replace function relay.web_allow_target_hash(p_target jsonb) returns text
 language sql immutable set search_path to ''
as $function$
  select encode(sha256(convert_to(p_target::text, 'utf8')), 'hex');
$function$;

create or replace function relay.web_allow_log(p_id uuid, p_event text) returns void
 language sql set search_path to ''
as $function$
  insert into relay.web_allow_events (allow_id, user_id, kind, event)
  select a.id, a.user_id, a.kind, p_event from relay.web_allows a where a.id = p_id;
$function$;

create or replace function relay.web_allow_sweep(p_user uuid) returns void
 language sql set search_path to ''
as $function$
  with gone as (
    update relay.web_allows set status = 'expired', end_reason = 'timeout'
     where user_id = p_user and status = 'pending' and expires_at <= now()
    returning id, user_id, kind
  )
  insert into relay.web_allow_events (allow_id, user_id, kind, event)
  select id, user_id, kind, 'expired' from gone;
$function$;

create or replace function relay.web_allow_phones(p_user uuid) returns jsonb
 language sql stable set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('node', n.id, 'bell_topic', n.bell_topic) order by n.id), '[]'::jsonb)
    from relay.nodes n
   where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
     and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window());
$function$;

create or replace function public.asn_relay_web_allow_create(p_user uuid, p_session uuid, p_kind text, p_target jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_lim jsonb := relay.web_allow_limits();
  v_level text := relay.web_allow_level(p_kind);
  v_dev text;
  v_hash text;
  v_phones jsonb;
  v_id uuid;
  v_exp timestamptz;
  v_last_ok timestamptz;
  v_fails int;
  v_last_fail timestamptz;
  v_row relay.web_allows;
begin
  if p_user is null or p_session is null or v_level is null or not relay.web_allow_target_ok(p_kind, p_target) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select s.device_hash into v_dev from relay.web_sessions s where s.session_id = p_session and s.user_id = p_user;
  if v_dev is null or not public.asn_relay_web_session_valid(p_session) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_allow:' || p_user::text));
  perform relay.web_allow_sweep(p_user);
  v_hash := relay.web_allow_target_hash(p_target);

  select * into v_row from relay.web_allows
   where user_id = p_user and web_session_id = p_session and kind = p_kind and target_hash = v_hash and status = 'pending'
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('id', v_row.id, 'status', 'pending', 'expires_at', v_row.expires_at, 'existing', true, 'phones', '[]'::jsonb);
  end if;
  if v_level = 'C' then
    select * into v_row from relay.web_allows
     where user_id = p_user and web_session_id = p_session and kind = p_kind and target_hash = v_hash and status = 'allowed'
       and decided_at > now() - make_interval(secs => (v_lim ->> 'c_level_seconds')::int)
     order by decided_at desc limit 1;
    if found then
      return jsonb_build_object('id', v_row.id, 'status', 'allowed', 'existing', true, 'phones', '[]'::jsonb);
    end if;
  end if;

  select max(coalesce(decided_at, expires_at)) filter (where status in ('allowed', 'used')) into v_last_ok
    from relay.web_allows where user_id = p_user;
  select count(*), max(coalesce(decided_at, expires_at)) into v_fails, v_last_fail
    from relay.web_allows
   where user_id = p_user and status in ('denied', 'expired') and created_at > coalesce(v_last_ok, 'epoch'::timestamptz);
  if v_fails >= (v_lim ->> 'account_fail_max')::int
     and v_last_fail > now() - make_interval(secs => (v_lim ->> 'account_cooldown_seconds')::int) then
    return jsonb_build_object('error', 'cooldown');
  end if;
  select max(coalesce(decided_at, expires_at)) filter (where status in ('allowed', 'used')) into v_last_ok
    from relay.web_allows where device_hash = v_dev;
  select count(*), max(coalesce(decided_at, expires_at)) into v_fails, v_last_fail
    from relay.web_allows
   where device_hash = v_dev and status in ('denied', 'expired') and created_at > coalesce(v_last_ok, 'epoch'::timestamptz);
  if v_fails >= (v_lim ->> 'browser_fail_max')::int
     and v_last_fail > now() - make_interval(secs => (v_lim ->> 'browser_cooldown_seconds')::int) then
    return jsonb_build_object('error', 'cooldown');
  end if;
  if (select count(*) from relay.web_allows where user_id = p_user and status = 'pending') >= (v_lim ->> 'pending_max')::int then
    return jsonb_build_object('error', 'too_many');
  end if;

  v_phones := relay.web_allow_phones(p_user);
  v_exp := now() + make_interval(secs => (v_lim ->> 'ttl_seconds')::int);
  if jsonb_array_length(v_phones) = 0 then
    insert into relay.web_allows (user_id, web_session_id, device_hash, kind, level, target, target_hash, status, expires_at, decided_at, end_reason)
      values (p_user, p_session, v_dev, p_kind, v_level, p_target, v_hash, 'phone_offline', v_exp, now(), 'phone_offline')
      returning id into v_id;
    perform relay.web_allow_log(v_id, 'phone_offline');
    return jsonb_build_object('error', 'phone_offline', 'id', v_id);
  end if;
  insert into relay.web_allows (user_id, web_session_id, device_hash, kind, level, target, target_hash, expires_at)
    values (p_user, p_session, v_dev, p_kind, v_level, p_target, v_hash, v_exp)
    returning id into v_id;
  perform relay.web_allow_log(v_id, 'created');
  return jsonb_build_object('id', v_id, 'status', 'pending', 'expires_at', v_exp, 'phones', v_phones);
end;
$function$;

create or replace function public.asn_relay_web_allow_status(p_user uuid, p_session uuid, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_row relay.web_allows;
begin
  perform relay.web_allow_sweep(p_user);
  select * into v_row from relay.web_allows where id = p_id and user_id = p_user and web_session_id = p_session;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'kind', v_row.kind, 'expires_at', v_row.expires_at);
end;
$function$;

create or replace function public.asn_relay_web_allow_cancel(p_user uuid, p_session uuid, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_id uuid;
begin
  perform relay.web_allow_sweep(p_user);
  update relay.web_allows set status = 'cancelled', end_reason = 'cancelled_by_web', decided_at = now()
   where id = p_id and user_id = p_user and web_session_id = p_session and status = 'pending'
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform relay.web_allow_log(v_id, 'cancelled');
  return jsonb_build_object('ok', true, 'phones', relay.web_allow_phones(p_user));
end;
$function$;

create or replace function public.asn_relay_web_allow_list(p_user uuid, p_actor text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_user is null or not exists (select 1 from relay.nodes n where n.id = p_actor and n.owner_user = p_user and n.status = 'active' and n.platform = 'android') then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform relay.web_allow_sweep(p_user);
  return jsonb_build_object('allows', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'level', a.level, 'target', a.target, 'target_hash', a.target_hash,
                                        'web_session_id', a.web_session_id, 'expires_at', a.expires_at) order by a.created_at)
      from relay.web_allows a where a.user_id = p_user and a.status = 'pending'), '[]'::jsonb));
end;
$function$;

create or replace function public.asn_relay_web_allow_sign_fields(p_user uuid, p_actor text, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_row relay.web_allows;
  v_pub text;
begin
  if p_user is null or not exists (select 1 from relay.nodes n where n.id = p_actor and n.owner_user = p_user and n.status = 'active' and n.platform = 'android') then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform relay.web_allow_sweep(p_user);
  select * into v_row from relay.web_allows where id = p_id and user_id = p_user and status = 'pending';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select k.sign_pub into v_pub from relay.device_keys k where k.node = p_actor and public.asn_device_key_trusted(p_actor, p_actor, k.sign_pub);
  if v_pub is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  return jsonb_build_object('id', v_row.id, 'user_id', v_row.user_id, 'web_session_id', v_row.web_session_id, 'kind', v_row.kind,
    'target_hash', v_row.target_hash, 'expires_ms', (extract(epoch from v_row.expires_at) * 1000)::bigint, 'sign_pub', v_pub);
end;
$function$;

create or replace function public.asn_relay_web_allow_decide(p_user uuid, p_actor text, p_id uuid, p_decision text, p_sign_pub text, p_signature text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_row relay.web_allows;
  v_status text := case p_decision when 'approve' then 'allowed' when 'deny' then 'denied' else null end;
begin
  if v_status is null or p_signature is null or p_signature !~ '^[A-Za-z0-9_-]{86}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null or not exists (select 1 from relay.nodes n where n.id = p_actor and n.owner_user = p_user and n.status = 'active' and n.platform = 'android')
     or not public.asn_device_key_trusted(p_actor, p_actor, p_sign_pub) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  update relay.web_allows set status = v_status, decided_at = now(), decided_by = p_actor, sign_pub = p_sign_pub, signature = p_signature,
         end_reason = case v_status when 'denied' then 'denied_by_phone' else null end
   where id = p_id and user_id = p_user and status = 'pending' and expires_at > now()
  returning * into v_row;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform relay.web_allow_log(v_row.id, case v_status when 'allowed' then 'allowed' else 'denied' end);
  return jsonb_build_object('ok', true, 'status', v_status, 'phones', relay.web_allow_phones(p_user));
end;
$function$;

create or replace function public.asn_relay_web_allow_consume(p_user uuid, p_session uuid, p_kind text, p_target jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_level text := relay.web_allow_level(p_kind);
  v_hash text;
  v_id uuid;
begin
  if p_user is null or p_session is null or v_level is null or not relay.web_allow_target_ok(p_kind, p_target) then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  if not public.asn_relay_web_session_valid(p_session) then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  v_hash := relay.web_allow_target_hash(p_target);
  if v_level = 'B' then
    update relay.web_allows set status = 'used', used_at = now()
     where id = (select a.id from relay.web_allows a
                  where a.user_id = p_user and a.web_session_id = p_session and a.kind = p_kind and a.target_hash = v_hash
                    and a.status = 'allowed' and a.used_at is null
                  order by a.decided_at limit 1 for update skip locked)
    returning id into v_id;
    if v_id is null then
      return jsonb_build_object('error', 'not_allowed');
    end if;
    perform relay.web_allow_log(v_id, 'used');
    return jsonb_build_object('ok', true);
  end if;
  select a.id into v_id from relay.web_allows a
   where a.user_id = p_user and a.web_session_id = p_session and a.kind = p_kind and a.target_hash = v_hash and a.status = 'allowed'
     and a.decided_at > now() - make_interval(secs => (relay.web_allow_limits() ->> 'c_level_seconds')::int)
   order by a.decided_at desc limit 1;
  if v_id is null then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_web_allow_create(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_status(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_cancel(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_list(uuid, text) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_sign_fields(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_decide(uuid, text, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.asn_relay_web_allow_consume(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_web_allow_create(uuid, uuid, text, jsonb) to service_role;
grant execute on function public.asn_relay_web_allow_status(uuid, uuid, uuid) to service_role;
grant execute on function public.asn_relay_web_allow_cancel(uuid, uuid, uuid) to service_role;
grant execute on function public.asn_relay_web_allow_list(uuid, text) to service_role;
grant execute on function public.asn_relay_web_allow_sign_fields(uuid, text, uuid) to service_role;
grant execute on function public.asn_relay_web_allow_decide(uuid, text, uuid, text, text, text) to service_role;
grant execute on function public.asn_relay_web_allow_consume(uuid, uuid, text, jsonb) to service_role;
revoke all on function relay.web_allow_limits(), relay.web_allow_level(text), relay.web_allow_target_ok(text, jsonb), relay.web_allow_target_hash(jsonb), relay.web_allow_log(uuid, text), relay.web_allow_sweep(uuid), relay.web_allow_phones(uuid) from public, anon, authenticated;
grant execute on function relay.web_allow_limits(), relay.web_allow_level(text), relay.web_allow_target_ok(text, jsonb), relay.web_allow_target_hash(jsonb), relay.web_allow_log(uuid, text), relay.web_allow_sweep(uuid), relay.web_allow_phones(uuid) to service_role;

create or replace function public.asn_relay_push_targets(p_user uuid, p_kind text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
begin
  if p_kind is null or p_kind not in ('owner_mail', 'waiting', 'confirm', 'web_allow') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null then
    return jsonb_build_object('targets', '[]'::jsonb);
  end if;
  if p_kind in ('confirm', 'web_allow') then
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'token', t.token) order by t.node), '[]'::jsonb) into v_out
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes');
    return jsonb_build_object('targets', v_out);
  end if;
  with due as (
    select t.node
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes')
  ), sent as (
    update relay.push_tokens t set last_sent_at = now()
      from due
     where t.node = due.node and (t.last_sent_at is null or t.last_sent_at < now() - interval '60 seconds')
    returning t.node, t.token
  )
  select coalesce(jsonb_agg(jsonb_build_object('node', node, 'token', token) order by node), '[]'::jsonb) into v_out from sent;
  return jsonb_build_object('targets', v_out);
end;
$function$;
revoke all on function public.asn_relay_push_targets(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_push_targets(uuid, text) to service_role;

commit;
