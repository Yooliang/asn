begin;

create or replace function public.asn_relay_link_take(p_topics text[], p_mail uuid default null, p_room text default null, p_room_seq bigint default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_user uuid;
  v_seq bigint;
  v_items jsonb;
  v_out jsonb := '[]'::jsonb;
  v_notices boolean := p_mail is null and p_room is null;
  r record;
begin
  for v_n in
    select n.* from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.bell_topic = any(p_topics) and n.status = 'active' and t.status = 'active' and t.features->'link_push' = 'true'::jsonb
       and (p_room is null or n.kind = 'web')
     order by n.id
  loop
    if v_n.kind = 'web' and not exists (select 1 from relay.web_sessions s where s.node_id = v_n.id and public.asn_relay_web_session_valid(s.session_id)) then
      continue;
    end if;
    v_user := case when v_n.kind = 'web' then v_n.owner_user end;
    v_items := '[]'::jsonb;
    insert into relay.link_seq (node, seq) values (v_n.id, floor(extract(epoch from now()))::bigint) on conflict (node) do nothing;
    select s.seq into v_seq from relay.link_seq s where s.node = v_n.id for update;
    for r in
      select x.* from (
        select m.id as mail_id, null::text as room_id, null::bigint as room_seq, m.created_at as at
          from relay.messages m
         where p_room is null and m.to_node = v_n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%')
           and (m.id = p_mail or m.fanout_id = p_mail or (v_notices and m.kind is not null and m.created_at > now() - interval '10 minutes'))
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.mail_id = m.id)
        union all
        select null, g.room_id, g.seq, g.at
          from relay.room_members mb
          join relay.rooms rr on rr.id = mb.room_id
          join relay.room_messages g on g.room_id = mb.room_id and g.seq > mb.visible_from_seq
           and g.seq >= case when v_notices then rr.last_seq - 19 else p_room_seq end
         where p_mail is null and v_user is not null and mb.member = '~u:' || v_user::text and relay.room_is_member(mb.room_id, mb.member)
           and case when v_notices then g.from_kind = 'system' and g.at > now() - interval '10 minutes'
                    else mb.room_id = p_room and g.seq = p_room_seq end
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.room_id = g.room_id and l.room_seq = g.seq)
      ) x
      order by x.at, x.mail_id, x.room_id, x.room_seq
      limit 50
    loop
      v_seq := v_seq + 1;
      insert into relay.link_log (node, seq, mail_id, room_id, room_seq) values (v_n.id, v_seq, r.mail_id, r.room_id, r.room_seq);
      v_items := v_items || jsonb_build_array(jsonb_build_object('seq', v_seq)
        || case when r.mail_id is not null then jsonb_build_object('mail', relay.link_mail_view(r.mail_id))
                else jsonb_build_object('room', r.room_id, 'room_seq', r.room_seq) end);
    end loop;
    if jsonb_array_length(v_items) > 0 then
      update relay.link_seq set seq = v_seq where node = v_n.id;
      delete from relay.link_log where node = v_n.id and at < now() - interval '3 days';
      v_out := v_out || jsonb_build_array(jsonb_build_object('node', v_n.id, 'tenant', v_n.tenant_id, 'user', v_user, 'items', v_items));
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_link_take(text[], uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.asn_relay_link_take(text[], uuid, text, bigint) to service_role;

create or replace function public.asn_relay_link_account(p_node text)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (
    select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.id = p_node and n.status = 'active' and t.status = 'active' and t.features->'link_push' = 'true'::jsonb
  );
$function$;
revoke all on function public.asn_relay_link_account(text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_account(text) to service_role;

create or replace function public.asn_relay_link_cmd_target(p_topic text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object('node', n.id, 'tenant', n.tenant_id)
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id
   where n.bell_topic = p_topic and n.status = 'active'
     and coalesce(n.kind, '') not in ('web', 'cloud')
     and t.status = 'active' and t.features->'link_push' = 'true'::jsonb;
$function$;
revoke all on function public.asn_relay_link_cmd_target(text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_cmd_target(text) to service_role;

create or replace function public.asn_relay_web_touch(p_user uuid, p_session uuid, p_device_hash text, p_label text, p_create boolean default true, p_pin boolean default false)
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
  v_ended jsonb := '[]'::jsonb;
  v_held boolean;
begin
  if p_user is null or p_session is null or p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  v_held := coalesce(p_pin, false) and relay.web_pin_held(p_user);
  select * into v_s from relay.web_sessions where session_id = p_session for update;
  if found then
    if v_s.user_id <> p_user or v_s.device_hash <> p_device_hash then
      return jsonb_build_object('error', 'forbidden');
    end if;
    if v_s.signed_out_at is not null then
      return jsonb_build_object('error', 'signed_out')
        || relay.web_ended((select n.tenant_id from relay.nodes n where n.id = v_s.node_id and v_s.signed_out_at > now() - interval '35 minutes'), jsonb_build_array(v_s.node_id));
    end if;
    select * into v_n from relay.nodes where id = v_s.node_id;
    if not found or v_n.status <> 'active' then
      return jsonb_build_object('error', 'signed_out');
    end if;
    if v_n.tenant_id is not null and not exists (select 1 from relay.tenants t where t.id = v_n.tenant_id and t.status = 'active') then
      return jsonb_build_object('error', 'tenant_inactive');
    end if;
    if v_s.first_seen_at < now() - relay.web_max_age() then
      v_ended := relay.web_end_sessions(p_user, array[v_s.id], 'max_age') -> 'nodes';
      return jsonb_build_object('error', 'signed_out') || relay.web_ended(v_n.tenant_id, v_ended);
    end if;
    if v_s.last_seen_at < now() - relay.web_idle_for(p_user) then
      if not v_held then
        v_ended := relay.web_end_sessions(p_user, array[v_s.id], 'idle') -> 'nodes';
        return jsonb_build_object('error', 'signed_out') || relay.web_ended(v_n.tenant_id, v_ended);
      end if;
      v_ended := relay.web_lock_sessions(p_user, v_s.id, true);
      v_s.opened_at := null;
    end if;
    if v_s.last_seen_at < now() - interval '30 seconds' then
      update relay.web_sessions set last_seen_at = now() where id = v_s.id;
      update relay.nodes set last_seen_at = now() where id = v_n.id;
      select v_ended || coalesce(jsonb_agg(n.id order by n.id), '[]'::jsonb) into v_ended
        from relay.nodes n join relay.tenants t on t.id = n.tenant_id
       where t.id = v_n.tenant_id and t.link_off_at > now() - interval '35 minutes' and n.kind = 'web' and n.status = 'active';
    end if;
    return jsonb_build_object('node', jsonb_build_object('id', v_n.id, 'bell_topic', v_n.bell_topic, 'role', v_n.role, 'tenant_id', v_n.tenant_id, 'ends_at', relay.web_ends_at(v_s.first_seen_at)), 'created', false)
      || relay.web_ended(v_n.tenant_id, v_ended)
      || case when p_pin then relay.web_pin_state(p_user, v_s.opened_at) else '{}'::jsonb end;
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
  if not v_held or (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and kind = 'web') >= 10 then
    v_ended := v_ended || (relay.web_end_sessions(p_user, array(select id from relay.web_sessions
      where user_id = p_user and signed_out_at is null and last_seen_at < now() - relay.web_idle_for(p_user)), 'idle') -> 'nodes');
  end if;
  v_ended := v_ended || (relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and signed_out_at is null and first_seen_at < now() - relay.web_max_age()), 'max_age') -> 'nodes');
  v_ended := v_ended || (relay.web_end_sessions(p_user, array(select id from relay.web_sessions
    where user_id = p_user and device_hash = p_device_hash and signed_out_at is null), 'replaced') -> 'nodes');
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and kind = 'web') >= 10 then
    return jsonb_build_object('error', 'too_many') || relay.web_ended(v_t.id, v_ended);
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
        return jsonb_build_object('error', 'internal') || relay.web_ended(v_t.id, v_ended);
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
  return jsonb_build_object('node', jsonb_build_object('id', v_id, 'bell_topic', v_topic, 'role', 'member', 'tenant_id', v_t.id, 'ends_at', relay.web_ends_at(now())),
    'created', true, 'first', v_first, 'notice', v_notice) || relay.web_ended(v_t.id, v_ended)
    || case when p_pin then relay.web_pin_state(p_user, null) else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_web_touch(uuid, uuid, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_web_touch(uuid, uuid, text, text, boolean, boolean) to service_role;

commit;
