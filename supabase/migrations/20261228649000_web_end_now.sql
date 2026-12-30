begin;

set local lock_timeout = '5s';

create or replace function relay.web_view_knock(p_nodes jsonb)
 returns jsonb language sql stable set search_path to ''
as $function$
  select coalesce((
    select jsonb_build_object('view_topics', jsonb_agg(distinct n.bell_topic order by n.bell_topic))
      from relay.term_views v join relay.nodes n on n.id = v.to_node
     where v.from_node in (select jsonb_array_elements_text(case when jsonb_typeof(p_nodes) = 'array' then p_nodes else '[]'::jsonb end))
       and v.end_reason = 'web_ended' and v.ended_at = now() and n.status = 'active'
    having count(*) > 0), '{}'::jsonb);
$function$;
revoke all on function relay.web_view_knock(jsonb) from public, anon, authenticated;

create or replace function relay.tenant_off_end_views() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_nodes text[];
begin
  perform pg_advisory_xact_lock(hashtext('web_touch:' || new.owner_user::text));
  select coalesce(array_agg(n.id order by n.id), array[]::text[]) into v_nodes from relay.nodes n where n.tenant_id = new.id and n.kind = 'web' and n.status = 'active';
  perform relay.web_end_views(v_nodes);
  return null;
end;
$function$;
revoke all on function relay.tenant_off_end_views() from public, anon, authenticated;
drop trigger if exists tenants_off_end_views on relay.tenants;
create trigger tenants_off_end_views after update of status on relay.tenants for each row when (old.status = 'active' and new.status <> 'active') execute function relay.tenant_off_end_views();

create or replace function relay.web_ended(p_tenant uuid, p_nodes jsonb)
 returns jsonb language sql stable set search_path to ''
as $function$
  select case when p_tenant is null or coalesce(jsonb_array_length(p_nodes), 0) = 0 then '{}'::jsonb
    else jsonb_build_object('ended', jsonb_build_object('tenant', p_tenant, 'nodes', p_nodes) || relay.web_view_knock(p_nodes)) end;
$function$;
revoke all on function relay.web_ended(uuid, jsonb) from public, anon, authenticated;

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
  perform relay.web_end_views(v_nodes);
  if coalesce(array_length(v_nodes, 1), 0) > 0 then
    insert into relay.account_events (user_id, event, detail) values (p_user, 'web_logout', jsonb_build_object('reason', p_reason, 'count', array_length(v_nodes, 1), 'nodes', to_jsonb(v_nodes)));
  end if;
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics, 'nodes', to_jsonb(v_nodes)) || relay.web_view_knock(to_jsonb(v_nodes));
end;
$function$;
revoke all on function relay.web_end_sessions(uuid, uuid[], text) from public, anon, authenticated;

create or replace function public.asn_relay_web_logout_all(p_user uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_nodes text[];
  v_topics jsonb;
  v_linked jsonb;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select coalesce(array_agg(node_id), array[]::text[]) into v_nodes from relay.web_sessions where user_id = p_user and signed_out_at is null;
  select coalesce(jsonb_agg(node_id order by node_id), '[]'::jsonb) into v_linked from relay.web_sessions
   where user_id = p_user and (signed_out_at is null or signed_out_at > now() - interval '35 minutes');
  update relay.web_sessions set signed_out_at = now() where user_id = p_user and signed_out_at is null;
  select coalesce(jsonb_agg(n.bell_topic), '[]'::jsonb) into v_topics from relay.nodes n where n.id = any(v_nodes);
  update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web';
  perform relay.web_end_views(v_nodes);
  insert into relay.account_events (user_id, event, detail) values (p_user, 'web_logout_all', jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0)));
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics, 'nodes', v_linked) || relay.web_view_knock(to_jsonb(v_nodes));
end;
$function$;
revoke all on function public.asn_relay_web_logout_all(uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_logout_all(uuid) to service_role;

create or replace function public.asn_relay_web_pin(p_user uuid, p_session uuid, p_op text, p_hash text default null, p_old text default null, p_key uuid default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_s relay.web_sessions%rowtype;
  v_r jsonb;
  v_nodes jsonb := '[]'::jsonb;
  v_reset boolean := false;
  v_notice jsonb := null;
  v_same boolean;
begin
  if p_user is null or p_session is null or p_op is null or p_op not in ('set', 'open', 'lock', 'forgot')
     or (p_op <> 'lock' and coalesce(p_hash, '') !~ '^[0-9a-f]{64}$') or (p_old is not null and (p_op = 'forgot' or p_old !~ '^[0-9a-f]{64}$')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select * into v_s from relay.web_sessions where session_id = p_session and user_id = p_user and signed_out_at is null for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_op = 'lock' then
    v_nodes := relay.web_lock_sessions(p_user, v_s.id, true);
    return jsonb_build_object('ok', true, 'nodes', v_nodes) || relay.web_view_knock(v_nodes) || relay.web_pin_state(p_user, null);
  end if;
  if p_op = 'open' then
    v_r := relay.web_pin_try(p_user, p_hash);
    if v_r ? 'error' then
      return v_r;
    end if;
    update relay.web_sessions set opened_at = now(), opened_before = true, last_seen_at = now() where id = v_s.id;
    return v_r;
  end if;
  if relay.web_pin_free(p_user) then
    return jsonb_build_object('error', 'pin_free');
  end if;
  select pin_hash = p_hash and set_at = set_key_at and set_at > now() - relay.web_pin_fresh() into v_same
    from relay.web_pins where user_id = p_user and set_key = p_key;
  if v_same then
    return jsonb_build_object('ok', true, 'nodes', v_nodes);
  end if;
  update relay.web_pins set set_key = null, set_key_at = null where user_id = p_user and set_key = p_key;
  if p_op = 'forgot' and relay.web_pin_held(p_user) then
    if v_s.opened_before or v_s.first_seen_at <= now() - relay.web_pin_fresh() then
      return jsonb_build_object('error', 'pin_stale');
    end if;
    update relay.web_pins set pin_hash = p_hash, failed = 0, locked_until = null, set_at = now(), set_key = p_key, set_key_at = case when p_key is not null then now() end where user_id = p_user;
    v_nodes := relay.web_lock_sessions(p_user, v_s.id, false);
    v_reset := true;
  elsif relay.web_pin_held(p_user) then
    if p_old is null then
      return jsonb_build_object('error', 'pin_exists');
    end if;
    v_r := relay.web_pin_try(p_user, p_old);
    if v_r ? 'error' then
      return v_r;
    end if;
    update relay.web_pins set pin_hash = p_hash, set_at = now(), set_key = p_key, set_key_at = case when p_key is not null then now() end where user_id = p_user;
    v_nodes := relay.web_lock_sessions(p_user, v_s.id, false);
  else
    insert into relay.web_pins (user_id, pin_hash, set_at, set_key, set_key_at) values (p_user, p_hash, now(), p_key, case when p_key is not null then now() end);
  end if;
  update relay.web_sessions set opened_at = now(), opened_before = true, last_seen_at = now() where id = v_s.id;
  insert into relay.account_events (user_id, event, node) values (p_user, case when v_reset then 'web_pin_reset' else 'web_pin_set' end, v_s.node_id);
  if v_reset then
    begin
      v_r := public.asn_relay_send_notice(v_s.node_id, 'web_login',
        '網頁版的 PIN 重設了' || E'\n' || '瀏覽器：' || v_s.browser || E'\n' || '時間：' || to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') || '（台北時間）' || E'\n'
        || '如果不是你，請到設備頁登出所有網頁，再設一組新的 PIN。', 3, interval '1 hour');
      v_notice := jsonb_build_object('notify', coalesce(v_r ->> 'notify', 'failed'), 'bell_topics', coalesce(v_r -> 'bell_topics', '[]'::jsonb), 'mail_id', v_r -> 'send' -> 'id');
    exception when others then
      raise warning 'web_pin: notice failed: %', sqlerrm;
      v_notice := jsonb_build_object('notify', 'failed', 'bell_topics', '[]'::jsonb);
    end;
  end if;
  return jsonb_build_object('ok', true, 'nodes', v_nodes) || relay.web_view_knock(v_nodes) || case when v_reset then jsonb_build_object('notice', v_notice) else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_web_pin(uuid, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_pin(uuid, uuid, text, text, text, uuid) to service_role;

create or replace function public.asn_relay_device_web_pin_set(p_user uuid, p_actor text, p_hash text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_nodes jsonb;
begin
  if p_user is null or p_actor is null or coalesce(p_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_actor) or exists (select 1 from relay.nodes where id = p_actor and kind = 'web') then
    return jsonb_build_object('error', 'not_owner');
  end if;
  if relay.web_pin_free(p_user) then
    return jsonb_build_object('error', 'pin_free');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  insert into relay.web_pins (user_id, pin_hash) values (p_user, p_hash)
    on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed = 0, locked_until = null, set_at = now();
  v_nodes := relay.web_lock_sessions(p_user, null, true);
  insert into relay.account_events (user_id, event, node) values (p_user, 'web_pin_set', p_actor);
  return jsonb_build_object('ok', true, 'nodes', v_nodes) || relay.web_view_knock(v_nodes);
end;
$function$;
revoke all on function public.asn_relay_device_web_pin_set(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_device_web_pin_set(uuid, text, text) to service_role;

create or replace function public.asn_relay_term_view_start(p_actor text, p_signed_user uuid, p_id uuid, p_to_node text, p_window_name text, p_d_eph_pub text, p_d_sig text, p_expires_at timestamptz, p_scope text, p_partner_id text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_topic text;
  v_bell text;
  v_to_pub text;
  v_max int;
  v_pid text;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if exists (select 1 from relay.nodes where id = p_actor and kind = 'web') then
    perform pg_advisory_xact_lock(hashtext('web_touch:' || p_signed_user::text));
    if not exists (select 1 from relay.web_sessions s join relay.nodes n on n.id = s.node_id join relay.tenants t on t.id = n.tenant_id
                    where s.node_id = p_actor and s.user_id = p_signed_user and s.signed_out_at is null and n.status = 'active' and t.status = 'active'
                      and (s.opened_at is not null or not relay.web_pin_held(p_signed_user))) then
      return jsonb_build_object('error', 'forbidden');
    end if;
  end if;
  if p_id is null or p_to_node is null or p_to_node = p_actor
     or coalesce(char_length(p_window_name), 0) not between 1 and 64 or p_window_name ~ '[[:cntrl:]]'
     or p_d_eph_pub is null or p_d_eph_pub !~ '^[A-Za-z0-9_-]{43}$'
     or p_d_sig is null or p_d_sig !~ '^[A-Za-z0-9_-]+$' or char_length(p_d_sig) not between 86 and 700
     or p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '10 minutes 30 seconds'
     or p_scope is null or p_scope not in ('view', 'input')
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_signed_user, p_to_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if exists (select 1 from relay.nodes where id = p_actor and kind = 'web') and not relay.web_view_version_ok(p_to_node) then
    return jsonb_build_object('error', 'unsupported');
  end if;
  v_pid := relay.partner_resolve(p_to_node, p_window_name, true);
  if p_partner_id is not null and (relay.partner_name_on(p_to_node, p_partner_id) is null
       or v_pid is distinct from p_partner_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform public.asn_relay_term_view_expire();
  perform pg_advisory_xact_lock(hashtext('term_view_start:' || p_to_node));
  if exists (select 1 from relay.term_views where id = p_id) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.term_views
    set status = 'ended', end_reason = 'viewer_ended', ended_at = now(), topic = null, d_eph_pub = null, d_sig = null, t_eph_pub = null, t_sig = null
    where from_node = p_actor and to_node = p_to_node and (window_name = p_window_name or partner_id = p_partner_id) and scope = p_scope and status <> 'ended';
  v_max := case p_scope when 'input' then 1 else 3 end;
  if (select count(*) from relay.term_views where to_node = p_to_node and scope = p_scope and status <> 'ended') >= v_max then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.term_views where from_node = p_actor and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select bell_topic into v_bell from relay.nodes where id = p_to_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select sign_pub into v_to_pub from relay.device_keys where node = p_to_node;
  if not found then
    return jsonb_build_object('error', 'no_key');
  end if;
  v_topic := case p_scope when 'input' then 'ti_' else 'tv_' end
    || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  if relay.partner_name_on(p_to_node, v_pid) is null then
    v_pid := null;
  end if;
  insert into relay.term_views (id, from_node, to_node, window_name, scope, topic, d_eph_pub, d_sig, expires_at, partner_id)
    values (p_id, p_actor, p_to_node, p_window_name, p_scope, v_topic, p_d_eph_pub, p_d_sig, p_expires_at, v_pid);
  return jsonb_build_object('id', p_id, 'topic', v_topic, 'bell_topic', v_bell, 'to_pub', v_to_pub, 'scope', p_scope);
end;
$function$;
revoke all on function public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text) to service_role;

commit;
