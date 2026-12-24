begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_read_sync(p_actor text, p_signed_user uuid, p_marks jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_ms numeric;
  v_good jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_reason text;
  v_sync jsonb;
begin
  if p_signed_user is null or p_actor is null
     or not exists (select 1 from relay.nodes where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_marks is null or jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for m in select * from jsonb_array_elements(p_marks) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'key'), '') <> 'string' then 'bad_key'
      when char_length(m->>'key') not between 3 and 140 then 'bad_key'
      when (m->>'key') ~ '[\u0001-\u001f\u007f]' then 'bad_key'
      when (m->>'key') ~ '^p_' and (m->>'key') !~ '^p_[0-9a-f]{20}$' then 'bad_key'
      when coalesce(jsonb_typeof(m->'at'), '') <> 'number' then 'bad_at'
      when (m->>'at')::numeric <= 0 or (m->>'at')::numeric > 4102444800000 then 'bad_at'
      else null
    end;
    if v_reason is null then
      v_good := v_good || jsonb_build_array(m);
    else
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  if (select count(*) from relay.read_marks where user_id = p_signed_user) >= 2000
     and exists (select 1 from jsonb_array_elements(v_good) e
                 where not exists (select 1 from relay.read_marks r where r.user_id = p_signed_user and r.key = e->>'key')) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  for m in select * from jsonb_array_elements(v_good) loop
    v_ms := (m->>'at')::numeric;
    insert into relay.read_marks (user_id, key, read_at)
      values (p_signed_user, m->>'key', least(to_timestamp(v_ms / 1000.0), now() + interval '5 minutes'))
      on conflict (user_id, key) do update
        set read_at = greatest(relay.read_marks.read_at, excluded.read_at),
            updated_at = case when excluded.read_at > relay.read_marks.read_at then now() else relay.read_marks.updated_at end;
  end loop;
  v_sync := relay.pair_take_marks(p_signed_user, p_actor, v_good);
  delete from relay.read_marks where user_id = p_signed_user and updated_at < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'marks', relay.pair_marks(p_signed_user, coalesce((
    select jsonb_object_agg(key, floor(extract(epoch from read_at) * 1000)::bigint) from relay.read_marks where user_id = p_signed_user
  ), '{}'::jsonb))) || v_sync
  || case when jsonb_array_length(v_reasons) > 0
       then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
       else '{}'::jsonb end;
end;
$function$;

create or replace function relay.group_build_upgrade(p_user uuid, p_src_node text, p_src_agent text, p_seed integer, p_name text, p_extra text[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t uuid := relay.user_tenant(p_user);
  v_alias text := public.asn_person_alias(p_user);
  v_src text := case when coalesce(p_src_agent, '') = '' then p_src_node else p_src_node || '~' || p_src_agent end;
  v_id text := relay.group_new_id();
  v_oname text := (select t.owner_name from relay.tenants t where t.id = relay.user_tenant(p_user));
  v_name text;
  v_n integer := least(greatest(coalesce(p_seed, 40), 0), 50);
  v_copied integer := 0;
  v_last bigint;
  k text;
  r record;
  v_on boolean := relay.dm_rooms_on(p_user);
begin
  v_name := left(coalesce(nullif(btrim(p_name), ''),
    v_oname || ' 與 ' || case when coalesce(p_src_agent, '') = '' then p_src_node else p_src_agent end || ' 的群組'), 60);
  insert into relay.rooms (id, name, created_by, tenant_id, created_by_user, origin)
    values (v_id, v_name, '~u:' || p_user::text, v_t, p_user,
            jsonb_build_object('node', p_src_node, 'agent', nullif(p_src_agent, '')));
  insert into relay.room_pins (room_id) values (v_id);
  perform relay.group_add_human(v_id, p_user, 'owner', 'upgrade', 0);
  perform relay.group_add_ai(v_id, v_src, p_user, 'upgrade', 0);
  foreach k in array coalesce(p_extra, array[]::text[]) loop
    if k <> v_src then perform relay.group_add_ai(v_id, k, p_user, 'upgrade', 0); end if;
  end loop;
  if v_n > 0 then
    for r in
      select * from (
        select * from (
        select (array_agg(m.body order by m.created_at, m.id))[1] as body,
               case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
               min(m.created_at) as at,
               case when v_on then case when bool_and(m.owner_signed) then 'owner' else 'member' end end as trust
        from relay.messages m
        where m.tenant_id = v_t and m.person_user = p_user
          and not (v_on and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))
          and ((m.from_agent = v_alias and m.to_node = p_src_node and coalesce(m.to_agent, '') = coalesce(p_src_agent, ''))
            or (m.from_agent is distinct from v_alias and m.from_node = p_src_node and coalesce(m.from_agent, '') = coalesce(p_src_agent, '')))
        group by coalesce(m.fanout_id, m.id)
        order by min(m.created_at) desc limit v_n
        ) o
        union all
        select h.body, h.dir, h.at, (select q.trust from relay.dm_legacy_ids l join relay.room_messages q on q.room_id = l.room_id and q.seq = l.seq where l.legacy_id = h.gid)
          from relay.pair_history(p_user, p_src_node, $3, null, null, v_n) h where v_on
        order by at desc limit v_n
      ) g order by g.at
    loop
      v_last := relay.room_append(v_id, case when r.dir = 'me' then '~u:' || p_user::text else v_src end,
                                coalesce(r.trust, case when r.dir = 'me' then 'owner' else 'member' end), left(r.body, 20000), '{}'::text[],
                                case when r.dir = 'me' then 'human' else 'ai' end, true,
                                case when r.dir = 'me' then p_user end, r.at);
      v_copied := v_copied + 1;
      if r.trust = 'owner' then
        update relay.room_messages q set owner_signed = true where q.room_id = v_id and q.seq = v_last;
      end if;
    end loop;
  end if;
  select last_seq into v_last from relay.rooms where id = v_id;
  update relay.room_members set read_seq = v_last where room_id = v_id;
  if v_copied > 0 then
    perform relay.group_system_msg(v_id, '~u:' || p_user::text, '這個群組由一對一對話升級而來，前面 ' || v_copied || ' 則是複製的開頭紀錄。');
  end if;
  return jsonb_build_object('id', v_id, 'name', v_name, 'copied', v_copied);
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
                 greatest((select max(m.acked_at) from relay.messages m
                   where m.to_node = r.id and m.acked_at > now() - interval '7 days' and m.to_agent is not distinct from u.to_agent), relay.pair_last_ack(r.id, u.to_agent)) as last_ack
            from (select to_agent, count(*) as cnt, min(created_at) as oldest
                    from relay.mail_waiting(r.id) group by to_agent) u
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
          select string_agg(x.nm, '、' order by x.oldest) into v_who
            from (
              select coalesce(nullif(btrim(left(regexp_replace(coalesce(u.to_agent, ''), '[[:cntrl:]]', ' ', 'g'), 20)), ''), '這台設備') as nm, u.oldest
                from (select to_agent, min(created_at) as oldest
                        from relay.mail_waiting(r.id) group by to_agent) u
               where u.oldest <= now() - interval '15 minutes'
                 and (exists (select 1 from relay.messages m
                              where m.to_node = r.id and m.acked_at > now() - interval '7 days' and m.to_agent is not distinct from u.to_agent)
                   or relay.pair_last_ack(r.id, u.to_agent) is not null)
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
            v_res := public.asn_relay_send_notice(r.id, 'inbox_watch', v_body, 3, interval '1 hour');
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

create or replace function public.asn_relay_inbox_quota_line(p_node text)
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
             when 'exhausted' then '用完（' || case d.wn when 'five_hour' then '5 小時額度' when 'weekly' then '每週額度' else '額度' end
                                 || '，' || to_char(d.rs::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI') || ' 重置）'
             when 'stale' then '查不到最新資料（上次讀取 ' || to_char(d.ra::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI') || '）'
             when 'ok' then '正常'
             else '查不到'
           end, '、'
           order by case d.st when 'exhausted' then 0 when 'stale' then 1 when 'unknown' then 2 else 3 end, d.rs, d.ra)
    into v_line
    from (
      select distinct j->>'state' as st, j->>'window' as wn, j->>'resets_at' as rs, j->>'read_at' as ra
        from (
          select public.asn_relay_partner_quota(m.to_partner_id) as j
            from (select distinct w.to_partner_id from relay.mail_waiting(p_node) w
                   where w.created_at <= now() - interval '15 minutes' and w.to_partner_id is not null
                     and (exists (select 1 from relay.messages k where k.to_partner_id = w.to_partner_id and k.acked_at > now() - interval '7 days')
                       or relay.pair_last_ack(p_node, w.to_agent) is not null)) m
        ) q
    ) d;
  return '額度：' || coalesce(v_line, '查不到');
  exception when others then
    raise warning 'inbox_quota_line: node % failed: %', p_node, sqlerrm;
    return '額度：查不到';
  end;
end;
$function$;

create or replace function public.asn_relay_send_bridge_notice(p_node text, p_reply_to uuid, p_body text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r relay.messages%rowtype;
  v_owner uuid;
  v_from_owner uuid;
  v_machine text;
  v_name text;
  v_text text;
  v_body text;
  v_n int;
  v_res jsonb;
  v_id uuid;
  v_topics jsonb := '[]'::jsonb;
  v_kind constant text := 'notice:bridge';
  v_agent constant text := 'ASN 通知';
  v_per_mail constant int := 3;
  v_per_hour constant int := 120;
  v_push_at constant int := 70;
  v_score int;
begin
  if p_node is null or p_reply_to is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_text := regexp_replace(coalesce(p_body, ''), '[\x01-\x08\x0b-\x1f\x7f]', '', 'g');
  if char_length(btrim(v_text)) < 1 or char_length(v_text) > 19936 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  select owner_user, nullif(btrim(name), '') into v_owner, v_machine from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform pg_advisory_xact_lock(hashtext('notice:' || p_node || ':' || v_kind));
  select * into r from relay.messages
    where id = p_reply_to and to_node = p_node and created_at > now() - interval '24 hours';
  if not found then
    r := relay.pair_origin(p_node, p_reply_to);
  end if;
  if r.from_node is null then
    return jsonb_build_object('error', 'no_origin');
  end if;
  if coalesce(r.kind, '') like 'notice:%' or r.from_agent = v_agent then
    return jsonb_build_object('error', 'is_notice');
  end if;
  select owner_user into v_from_owner from relay.nodes where id = r.from_node;
  if v_owner is null or v_from_owner is null or v_from_owner <> v_owner
     or not public.asn_user_owns_node(v_owner, p_node) or not public.asn_user_owns_node(v_owner, r.from_node) then
    return jsonb_build_object('error', 'cross_account');
  end if;
  v_score := relay.notice_score(p_node, 'bridge');
  if v_score < 0 then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and kind = v_kind and (reply_to = p_reply_to or reply_ref = p_reply_to);
  if v_n >= v_per_mail then
    return jsonb_build_object('ok', true, 'notify', 'per_mail_limit', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and kind = v_kind and created_at > now() - interval '1 hour';
  if v_n >= v_per_hour then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_name := coalesce(nullif(btrim(left(regexp_replace(coalesce(v_machine, ''), '[[:cntrl:]]', ' ', 'g'), 40)), ''), relay.device_label(p_node));
  v_body := v_name || '：' || v_text;
  v_res := public.asn_relay_send(p_node, v_agent, r.from_node, nullif(r.from_agent, ''), v_body, p_reply_to, false, null, false);
  if v_res is null or v_res ? 'error' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb, 'send', v_res);
  end if;
  v_id := nullif(coalesce(v_res ->> 'id', v_res ->> 'fanout_id'), '')::uuid;
  if v_id is null then
    raise exception 'asn_relay_send_bridge_notice: send result has no id';
  end if;
  update relay.messages set kind = v_kind, push_due = case when v_score >= v_push_at then now() end, reply_ref = case when reply_to is null then p_reply_to end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  v_topics := case
    when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics'
    when jsonb_typeof(v_res -> 'bell_topic') = 'string' then jsonb_build_array(v_res -> 'bell_topic')
    else '[]'::jsonb end;
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', v_topics, 'fanout', v_res -> 'fanout');
end;
$function$;

revoke all on function relay.group_build_upgrade(uuid, text, text, integer, text, text[]) from public, anon, authenticated;
grant execute on function relay.group_build_upgrade(uuid, text, text, integer, text, text[]) to service_role;

commit;
