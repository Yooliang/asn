begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_inbox_quota_list(p_node text)
 returns text
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_line text;
begin
  begin
  select string_agg(
           case d.st
             when 'exhausted' then '@notice.inbox_watch.quota_out' || E'\twindow=@notice.inbox_watch.window_' || case d.wn when 'five_hour' then '5h' when 'weekly' then 'week' else 'any' end
                                 || E'\treset=' || to_char(d.rs::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI')
             when 'stale' then '@notice.inbox_watch.quota_old' || E'\tread=' || to_char(d.ra::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI')
             when 'ok' then '@notice.inbox_watch.quota_ok'
             else '@notice.inbox_watch.quota_unknown'
           end, E'\n'
           order by case d.st when 'exhausted' then 0 when 'stale' then 1 when 'unknown' then 2 else 3 end, d.rs, d.ra)
    into v_line
    from (
      select distinct j->>'state' as st, j->>'window' as wn, j->>'resets_at' as rs, j->>'read_at' as ra
        from (
          select public.asn_relay_partner_quota(m.to_partner_id) as j
            from (select distinct to_partner_id from relay.messages
                   where to_node = p_node and acked_at is null and created_at <= now() - interval '15 minutes' and to_partner_id is not null
                     and exists (select 1 from relay.messages k where k.to_partner_id = relay.messages.to_partner_id and k.acked_at > now() - interval '7 days')) m
        ) q
    ) d;
  return coalesce(v_line, '@notice.inbox_watch.quota_unknown');
  exception when others then
    raise warning 'inbox_quota_list: node % failed: %', p_node, sqlerrm;
    return '@notice.inbox_watch.quota_unknown';
  end;
end;
$function$;
revoke all on function public.asn_relay_inbox_quota_list(text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_quota_list(text) to service_role;

create or replace function public.asn_relay_misroute_notice(p_node text, p_mail_id uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('misroute_notice:' || p_node));
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：信轉交錯了視窗' || E'\n' || '收發室把'
      || case when p_mail_id is null then '一則訊息' else '一封信（編號 ' || p_mail_id::text || '）' end
      || '轉交錯了視窗，可能已被讀取；收發室正在重新轉交給原收件人。';
    v_res := public.asn_relay_send_notice(p_node, 'misroute', v_body, 3, interval '1 hour', 'notice.misroute.wrong_window',
      jsonb_build_object('device', coalesce(nullif(v_computer, ''), relay.device_label(p_node)), 'what', case when p_mail_id is null then '@notice.misroute.part_message' else '@notice.misroute.part_mail' end)
        || case when p_mail_id is null then '{}'::jsonb else jsonb_build_object('message_id', p_mail_id::text) end);
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

create or replace function public.asn_relay_app_crash_notice(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := '這台電腦上的 ASN 剛才意外關閉，現在已重新開啟。關閉期間夥伴會顯示離線，請到名單確認它們都回來了。';
    v_res := public.asn_relay_send_notice(p_node, 'app_crash', v_body, 2, interval '1 hour', 'notice.app_crash.reopened', '{}'::jsonb);
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

create or replace function public.asn_relay_outbox_bad_notice(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := '這台電腦的回信寄件匣檔案壞了，裡面還沒寄出的回信無法再寄，可能有夥伴的回信沒送到對方。';
    v_res := public.asn_relay_send_notice(p_node, 'outbox_bad', v_body, 1, interval '1 hour', 'notice.outbox_bad.lost', '{}'::jsonb);
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

create or replace function public.asn_relay_no_plugin_notice(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := coalesce(nullif(v_computer, ''), '未命名設備') || '：有夥伴視窗沒有接上 ASN 外掛' || E'\n'
      || '沒有接上外掛的夥伴視窗，寫給你的回覆可能送不到你手上。先重開那些夥伴視窗；還是一樣，就重新開啟 ASN。';
    v_res := public.asn_relay_send_notice(p_node, 'no_plugin', v_body, 1, interval '7 days', case when nullif(v_computer, '') is null then 'notice.no_plugin.missing_unnamed' else 'notice.no_plugin.missing' end,
      case when nullif(v_computer, '') is null then '{}'::jsonb else jsonb_build_object('device', v_computer) end);
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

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
    if v_s.first_seen_at < now() - relay.web_max_age() then
      perform relay.web_end_sessions(p_user, array[v_s.id], 'max_age');
      return jsonb_build_object('error', 'signed_out');
    end if;
    if v_s.last_seen_at < now() - relay.web_idle_for(p_user) then
      perform relay.web_end_sessions(p_user, array[v_s.id], 'idle');
      return jsonb_build_object('error', 'signed_out');
    end if;
    if v_s.last_seen_at < now() - interval '30 seconds' then
      update relay.web_sessions set last_seen_at = now() where id = v_s.id;
      update relay.nodes set last_seen_at = now() where id = v_n.id;
    end if;
    return jsonb_build_object('node', jsonb_build_object('id', v_n.id, 'bell_topic', v_n.bell_topic, 'role', v_n.role, 'tenant_id', v_n.tenant_id), 'created', false);
  end if;
  if exists (select 1 from relay.web_session_retired where session_id = p_session) then
    return jsonb_build_object('error', 'signed_out');
  end if;
  if not coalesce(p_create, false) then
    return jsonb_build_object('error', 'unknown');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  perform relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and signed_out_at is null and last_seen_at < now() - relay.web_idle_for(p_user)), 'idle');
  perform relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and signed_out_at is null and first_seen_at < now() - relay.web_max_age()), 'max_age');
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
        || '如果不是你，請到設備頁登出所有網頁。', 3, interval '1 hour',
        'notice.web_login.new_browser', jsonb_build_object('browser', v_label, 'time', to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI')));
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

create or replace function public.asn_relay_inbox_watch(p_send boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
  a record;
  v_state relay.inbox_watch%rowtype;
  v_level text;
  v_stuck boolean;
  v_alert boolean;
  v_ok boolean;
  v_name text;
  v_body text;
  v_kind text;
  v_res jsonb;
  v_who text;
  v_who_list text;
  v_params jsonb;
  v_quota text;
  v_mins int;
  v_from timestamptz;
  v_nodes int := 0;
  v_stuck_n int := 0;
  v_alert_n int := 0;
  v_sent int := 0;
begin
  delete from relay.inbox_watch_log where at < now() - interval '30 days';
  for r in
    select n.id, n.name, n.machine, n.owner_user
      from relay.nodes n
     where n.status = 'active'
       and n.last_seen_at > now() - relay.online_window()
       and coalesce(n.kind, '') not in ('phone', 'web')
       and coalesce(n.platform, '') not in ('android', 'ios')
       and (n.inbox_hold_until is null or n.inbox_hold_until <= now())
  loop
    v_nodes := v_nodes + 1;
    begin
      select coalesce(sum(s.cnt) filter (where s.last_ack is not null), 0)::int as cnt,
             min(s.oldest) filter (where s.last_ack is not null) as oldest,
             count(*) filter (where s.last_ack is not null and s.oldest <= now() - interval '15 minutes')::int as agents15,
             coalesce(sum(s.cnt) filter (where s.last_ack is not null and s.oldest <= now() - interval '15 minutes'), 0)::int as cnt15,
             coalesce(bool_or(s.last_ack is not null and s.oldest <= now() - interval '60 minutes' and s.last_ack <= now() - interval '60 minutes'), false) as one60,
             count(*) filter (where s.last_ack is null)::int as orphans
        into a
        from (
          select u.to_agent, u.cnt, u.oldest,
                 (select max(m.acked_at) from relay.messages m
                   where m.to_node = r.id and m.acked_at > now() - interval '7 days' and m.to_agent is not distinct from u.to_agent) as last_ack
            from (select to_agent, count(*) as cnt, min(created_at) as oldest
                    from relay.messages where to_node = r.id and acked_at is null group by to_agent) u
        ) s;

      v_level := case when a.cnt = 0 then '0' when a.cnt <= 10 then '1-10' when a.cnt <= 50 then '10-50' else '50+' end;
      v_stuck := a.agents15 > 0;
      v_alert := a.agents15 >= 2 or a.one60;
      v_ok := a.cnt = 0 or a.oldest > now() - interval '5 minutes';
      select * into v_state from relay.inbox_watch where node = r.id for update;
      if not found then
        insert into relay.inbox_watch (node) values (r.id);
        select * into v_state from relay.inbox_watch where node = r.id;
      end if;
      v_name := coalesce(nullif(btrim(left(regexp_replace(coalesce(r.name, ''), '[[:cntrl:]]', ' ', 'g'), 40)), ''), relay.device_label(r.id));
      v_body := null;
      v_kind := null;

      if a.orphans > 0 and v_state.orphan_count = 0 then
        insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
          values (r.id, v_state.state, v_state.state, 'orphan', a.orphans, null, v_state.stuck_since, false, a.orphans);
      end if;

      if v_state.state = 'stuck' and v_state.updated_at < now() - interval '10 minutes' then
        update relay.inbox_watch set stuck_since = now(), alert_since = case when alert_since is null then null else now() end where node = r.id;
        v_state.stuck_since := now();
        if v_state.alert_since is not null then v_state.alert_since := now(); end if;
        insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
          values (r.id, 'stuck', 'stuck', 'reset_after_offline', a.cnt, a.oldest, now(), false, a.agents15);
      end if;

      if v_stuck and v_state.state = 'ok' then
        update relay.inbox_watch set state = 'stuck', stuck_since = now(), episode_oldest_at = a.oldest,
            alert_since = case when v_alert then now() end, shadow_noticed_at = null,
            level = v_level, last_count = a.cnt, last_oldest_at = a.oldest, stuck_agents = a.agents15, orphan_count = a.orphans, updated_at = now()
          where node = r.id;
        insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
          values (r.id, 'ok', 'stuck', 'marked', a.cnt, a.oldest, now(), v_alert, a.agents15);
      elsif v_stuck then
        update relay.inbox_watch set level = v_level, last_count = a.cnt, last_oldest_at = a.oldest, stuck_agents = a.agents15, orphan_count = a.orphans, updated_at = now()
          where node = r.id;
        if v_alert and v_state.alert_since is null then
          update relay.inbox_watch set alert_since = now() where node = r.id;
          v_state.alert_since := now();
          insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
            values (r.id, 'stuck', 'stuck', 'alert', a.cnt, a.oldest, v_state.stuck_since, true, a.agents15);
        elsif not v_alert and v_state.alert_since is not null and v_state.notified_at is null then
          update relay.inbox_watch set alert_since = null where node = r.id;
          v_state.alert_since := null;
        end if;
        if v_alert then
          select string_agg(x.nm, '、' order by x.oldest), string_agg(case when x.nm = '這台設備' then '@notice.inbox_watch.part_self' else x.nm end, E'\n' order by x.oldest) into v_who, v_who_list
            from (
              select coalesce(nullif(btrim(left(regexp_replace(coalesce(u.to_agent, ''), '[[:cntrl:]]', ' ', 'g'), 20)), ''), '這台設備') as nm, u.oldest
                from (select to_agent, min(created_at) as oldest
                        from relay.messages where to_node = r.id and acked_at is null group by to_agent) u
               where u.oldest <= now() - interval '15 minutes'
                 and exists (select 1 from relay.messages m
                              where m.to_node = r.id and m.acked_at > now() - interval '7 days' and m.to_agent is not distinct from u.to_agent)
               order by u.oldest
               limit 2
            ) x;
          v_who := v_who || case when a.agents15 > 2 then ' 等 ' || a.agents15 || ' 個夥伴的 ' else ' 的 ' end;
          v_mins := (extract(epoch from now() - a.oldest) / 60)::int;
          if v_state.notified_at is null and v_state.alert_since <= now() - interval '10 minutes' then
            v_kind := 'stuck';
            v_quota := public.asn_relay_inbox_quota_line(r.id);
            v_body := v_name || '：收信可能卡住了' || E'\n' || '還在線，但寄給 ' || v_who || a.cnt15 || ' 封信都沒有送到，最舊的已經等了 ' || v_mins || ' 分鐘。可能要重開 ASN。' || E'\n' || v_quota;
          elsif v_state.notified_at is not null and v_state.notified_at <= now() - interval '24 hours' then
            v_kind := 'remind';
            v_quota := public.asn_relay_inbox_quota_line(r.id);
            v_body := v_name || '：收信還是卡著' || E'\n' || '寄給 ' || v_who || a.cnt15 || ' 封信沒有送到，最舊的已經等了 ' || v_mins || ' 分鐘。' || E'\n' || v_quota;
          end if;
        end if;
      elsif v_ok and v_state.state = 'stuck' then
        update relay.inbox_watch set level = v_level, last_count = a.cnt, last_oldest_at = a.oldest, stuck_agents = 0, orphan_count = a.orphans, updated_at = now()
          where node = r.id;
        if v_state.notified_at is null then
          update relay.inbox_watch set state = 'ok', stuck_since = null, alert_since = null, episode_oldest_at = null, shadow_noticed_at = null, recovered_at = now()
            where node = r.id;
          insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
            values (r.id, 'stuck', 'ok', 'recovered_silent', a.cnt, a.oldest, v_state.stuck_since, v_state.shadow_noticed_at is not null, 0);
        else
          v_from := coalesce(v_state.episode_oldest_at, v_state.stuck_since);
          v_kind := 'recover';
          v_body := v_name || '：收信恢復了' || E'\n' || '卡了約 ' || (extract(epoch from now() - v_from) / 60)::int || ' 分鐘，現在都送到了。';
        end if;
      else
        update relay.inbox_watch set level = v_level, last_count = a.cnt, last_oldest_at = a.oldest, stuck_agents = a.agents15, orphan_count = a.orphans, updated_at = now()
          where node = r.id;
      end if;
      if v_stuck then v_stuck_n := v_stuck_n + 1; end if;
      if v_stuck and v_alert then v_alert_n := v_alert_n + 1; end if;

      if v_body is not null and not coalesce(p_send, false) then
        if v_kind = 'stuck' and v_state.shadow_noticed_at is null then
          update relay.inbox_watch set shadow_noticed_at = now() where node = r.id;
          insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
            values (r.id, 'stuck', 'stuck', 'notify', a.cnt15, a.oldest, v_state.stuck_since, true, a.agents15);
        end if;
      elsif v_body is not null then
        if r.owner_user is null or not public.asn_user_owns_node(r.owner_user, r.id) then
          raise warning 'inbox_watch: node % has no resolvable owner, skipped', r.id;
        else
          begin
            v_params := jsonb_build_object('device', v_name) || case when v_kind = 'recover'
              then jsonb_build_object('minutes', (extract(epoch from now() - v_from) / 60)::int)
              else jsonb_build_object('minutes', v_mins, 'count', a.cnt15, 'who_list', v_who_list, 'quota_list', public.asn_relay_inbox_quota_list(r.id),
                     'who', case when a.agents15 > 2 then '@notice.inbox_watch.part_who_more' else '@notice.inbox_watch.part_who' end)
                || case when a.agents15 > 2 then jsonb_build_object('who_count', a.agents15) else '{}'::jsonb end end;
            v_res := public.asn_relay_send_notice(r.id, 'inbox_watch', v_body, 3, interval '1 hour', 'notice.inbox_watch.' || v_kind, v_params);
            if v_res is null or v_res ? 'error' or v_res ->> 'notify' = 'failed' then
              raise warning 'inbox_watch: send for node % refused: %', r.id, coalesce(v_res ->> 'error', v_res ->> 'notify');
            elsif v_res ->> 'notify' = 'sent' then
              v_sent := v_sent + 1;
              if v_kind = 'recover' then
                update relay.inbox_watch set state = 'ok', stuck_since = null, alert_since = null, episode_oldest_at = null, shadow_noticed_at = null,
                    notified_at = null, recovered_at = now(), updated_at = now()
                  where node = r.id;
                insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
                  values (r.id, 'stuck', 'ok', 'recovered', a.cnt, a.oldest, v_state.stuck_since, true, 0);
              else
                update relay.inbox_watch set notified_at = now() where node = r.id;
                if v_kind = 'stuck' then
                  insert into relay.inbox_watch_log (node, from_state, to_state, note, cnt, oldest_at, stuck_since, would_notify, agents)
                    values (r.id, 'stuck', 'stuck', 'notify', a.cnt15, a.oldest, v_state.stuck_since, true, a.agents15);
                end if;
              end if;
            end if;
          exception when others then
            raise warning 'inbox_watch: send for node % failed: %', r.id, sqlerrm;
          end;
        end if;
      end if;
    exception when others then
      raise warning 'inbox_watch: node % failed: %', r.id, sqlerrm;
    end;
  end loop;
  return jsonb_build_object('nodes', v_nodes, 'stuck', v_stuck_n, 'alert', v_alert_n, 'sent', v_sent, 'send_enabled', coalesce(p_send, false));
end;
$function$;

commit;
