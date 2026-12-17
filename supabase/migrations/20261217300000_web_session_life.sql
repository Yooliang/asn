begin;

create or replace function relay.web_idle_timeout()
 returns interval language sql immutable set search_path to ''
as $function$
  select interval '7 days';
$function$;
revoke all on function relay.web_idle_timeout() from public, anon, authenticated;

create or replace function relay.web_end_sessions(p_user uuid, p_ids uuid[], p_reason text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_nodes text[];
  v_topics jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  with ended as (
    update relay.web_sessions set signed_out_at = now()
     where user_id = p_user and id = any(coalesce(p_ids, array[]::uuid[])) and signed_out_at is null
    returning node_id
  )
  select coalesce(array_agg(node_id), array[]::text[]) into v_nodes from ended;
  select coalesce(jsonb_agg(n.bell_topic order by n.id), '[]'::jsonb) into v_topics from relay.nodes n where n.id = any(v_nodes) and n.kind = 'web' and n.status = 'active';
  update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web';
  if coalesce(array_length(v_nodes, 1), 0) > 0 then
    insert into relay.account_events (user_id, event, detail) values (p_user, 'web_logout', jsonb_build_object('reason', p_reason, 'count', array_length(v_nodes, 1), 'nodes', to_jsonb(v_nodes)));
  end if;
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics);
end;
$function$;
revoke all on function relay.web_end_sessions(uuid, uuid[], text) from public, anon, authenticated;

create or replace function public.asn_relay_web_touch(p_user uuid, p_session uuid, p_device_hash text, p_label text, p_create boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_s relay.web_sessions%rowtype;
  v_n relay.nodes%rowtype;
  v_t relay.tenants%rowtype;
  v_id text;
  v_label text;
  v_first boolean;
  v_tries int := 0;
  v_topic text;
  v_res jsonb;
  v_notice jsonb := null;
begin
  if p_user is null or p_session is null or p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select * into v_s from relay.web_sessions where session_id = p_session for update;
  if found then
    if v_s.user_id <> p_user or v_s.device_hash <> p_device_hash then
      return jsonb_build_object('error', 'forbidden');
    end if;
    if v_s.signed_out_at is not null then
      return jsonb_build_object('error', 'signed_out');
    end if;
    select * into v_n from relay.nodes where id = v_s.node_id;
    if not found or v_n.status <> 'active' then
      return jsonb_build_object('error', 'signed_out');
    end if;
    if v_s.last_seen_at < now() - relay.web_idle_timeout() then
      perform relay.web_end_sessions(p_user, array[v_s.id], 'idle');
      return jsonb_build_object('error', 'signed_out');
    end if;
    if v_s.last_seen_at < now() - interval '30 seconds' then
      update relay.web_sessions set last_seen_at = now() where id = v_s.id;
      update relay.nodes set last_seen_at = now() where id = v_n.id;
    end if;
    return jsonb_build_object('node', jsonb_build_object('id', v_n.id, 'bell_topic', v_n.bell_topic, 'role', v_n.role, 'tenant_id', v_n.tenant_id), 'created', false);
  end if;
  if not coalesce(p_create, false) then
    return jsonb_build_object('error', 'unknown');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  perform relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and signed_out_at is null and last_seen_at < now() - relay.web_idle_timeout()), 'idle');
  perform relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and device_hash = p_device_hash and signed_out_at is null), 'replaced');
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and kind = 'web') >= 10 then
    return jsonb_build_object('error', 'too_many');
  end if;
  v_label := relay.web_browser_label(p_label);
  v_first := not exists (select 1 from relay.web_sessions where user_id = p_user and device_hash = p_device_hash);
  v_topic := 'relay-bell-' || replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  loop
    v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, can_roster, machine, status, last_seen_at, tenant_id, owner_user, platform, created_via)
        values (v_id, v_label, 'web:' || gen_random_uuid()::text, v_topic, 'web', 'member', false, false, v_label, 'active', now(), v_t.id, p_user, 'web', 'web-login');
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        return jsonb_build_object('error', 'internal');
      end if;
    end;
  end loop;
  insert into relay.web_sessions (user_id, session_id, device_hash, node_id, browser) values (p_user, p_session, p_device_hash, v_id, v_label);
  insert into relay.account_events (user_id, event, node) values (p_user, 'web_login', v_id);
  if v_first then
    begin
      v_res := public.asn_relay_send_notice(v_id, 'web_login',
        '新的瀏覽器登入' || E'\n' || '瀏覽器：' || v_label || E'\n' || '時間：' || to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') || '（台北時間）' || E'\n'
        || '如果不是你，請到設備頁登出所有網頁。', 3, interval '1 hour');
      v_notice := jsonb_build_object('notify', coalesce(v_res ->> 'notify', 'failed'), 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb), 'mail_id', v_res -> 'send' -> 'id');
    exception when others then
      raise warning 'web_touch: notice failed: %', sqlerrm;
      v_notice := jsonb_build_object('notify', 'failed', 'bell_topics', '[]'::jsonb);
    end;
  end if;
  return jsonb_build_object('node', jsonb_build_object('id', v_id, 'bell_topic', v_topic, 'role', 'member', 'tenant_id', v_t.id),
    'created', true, 'first', v_first, 'notice', v_notice);
end;
$function$;
revoke all on function public.asn_relay_web_touch(uuid, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_web_touch(uuid, uuid, text, text, boolean) to service_role;

create or replace function public.asn_relay_web_sessions_list(p_user uuid, p_session uuid default null)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('node', s.node_id, 'browser', s.browser, 'first_seen_at', s.first_seen_at,
           'last_seen_at', s.last_seen_at,
           'signed_out_at', coalesce(s.signed_out_at, case when s.last_seen_at < now() - relay.web_idle_timeout() then s.last_seen_at + relay.web_idle_timeout() end),
           'current', s.session_id = p_session)
           order by s.last_seen_at desc), '[]'::jsonb)
  from (select * from relay.web_sessions where user_id = p_user order by last_seen_at desc limit 50) s;
$function$;
revoke all on function public.asn_relay_web_sessions_list(uuid, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_sessions_list(uuid, uuid) to service_role;

create or replace function public.asn_relay_web_logout_one(p_user uuid, p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_ids uuid[];
begin
  if p_user is null or p_node is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select array_agg(id) into v_ids from relay.web_sessions where user_id = p_user and node_id = p_node;
  if v_ids is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  return relay.web_end_sessions(p_user, v_ids, 'one');
end;
$function$;
revoke all on function public.asn_relay_web_logout_one(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_web_logout_one(uuid, text) to service_role;

create or replace function public.asn_relay_web_session_valid(p_session uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select p_session is not null and exists (
    select 1 from relay.web_sessions s join relay.nodes n on n.id = s.node_id
     where s.session_id = p_session and s.signed_out_at is null and n.status = 'active' and n.kind = 'web'
       and s.last_seen_at >= now() - relay.web_idle_timeout());
$function$;
revoke all on function public.asn_relay_web_session_valid(uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_session_valid(uuid) to service_role;

create or replace function public.asn_relay_device_web_sessions(p_user uuid, p_actor text)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
begin
  if p_user is null or p_actor is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_actor) or exists (select 1 from relay.nodes where id = p_actor and kind = 'web') then
    return jsonb_build_object('error', 'not_owner');
  end if;
  return jsonb_build_object('sessions', public.asn_relay_web_sessions_list(p_user, null));
end;
$function$;
revoke all on function public.asn_relay_device_web_sessions(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_device_web_sessions(uuid, text) to service_role;

create or replace function public.asn_relay_device_web_logout(p_user uuid, p_actor text, p_node text, p_all boolean)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_user is null or p_actor is null or p_all is null or (p_all = (p_node is not null)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_actor) or exists (select 1 from relay.nodes where id = p_actor and kind = 'web') then
    return jsonb_build_object('error', 'not_owner');
  end if;
  if p_all then
    return public.asn_relay_web_logout_all(p_user);
  end if;
  return public.asn_relay_web_logout_one(p_user, p_node);
end;
$function$;
revoke all on function public.asn_relay_device_web_logout(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_device_web_logout(uuid, text, text, boolean) to service_role;

create or replace function public.asn_relay_web_sessions_purge()
 returns integer language plpgsql security definer set search_path to ''
as $function$
declare v_n integer;
begin
  perform relay.web_end_sessions(i.user_id, i.ids, 'idle')
     from (select user_id, array_agg(id) as ids from relay.web_sessions
            where signed_out_at is null and last_seen_at < now() - relay.web_idle_timeout() group by user_id) i;
  delete from relay.web_sessions where signed_out_at is not null and signed_out_at < now() - interval '90 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
revoke all on function public.asn_relay_web_sessions_purge() from public, anon, authenticated;
grant execute on function public.asn_relay_web_sessions_purge() to service_role;

commit;
