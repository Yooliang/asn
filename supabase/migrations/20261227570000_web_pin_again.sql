begin;

set local lock_timeout = '5s';

alter table relay.web_pins add column if not exists set_key uuid;
alter table relay.web_pins add column if not exists set_key_at timestamptz;

drop function if exists public.asn_relay_web_pin(uuid, uuid, text, text, text);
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
    return jsonb_build_object('ok', true, 'nodes', relay.web_lock_sessions(p_user, v_s.id, true)) || relay.web_pin_state(p_user, null);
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
  return jsonb_build_object('ok', true, 'nodes', v_nodes) || case when v_reset then jsonb_build_object('notice', v_notice) else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_web_pin(uuid, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_pin(uuid, uuid, text, text, text, uuid) to service_role;

commit;
