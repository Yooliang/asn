begin;

update relay.term_views set end_reason = 'viewer_gone' where end_reason = 'web_ended';
alter table relay.term_views drop constraint if exists term_views_reason_check;
alter table relay.term_views add constraint term_views_reason_check check (end_reason is null or end_reason = any (array['expired','viewer_ended','target_ended','rejected','viewer_gone','failed','mobile_off','held_prompt','busy','input_off','clock_off']));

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
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics, 'nodes', to_jsonb(v_nodes));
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
  insert into relay.account_events (user_id, event, detail) values (p_user, 'web_logout_all', jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0)));
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics, 'nodes', v_linked);
end;
$function$;
revoke all on function public.asn_relay_web_logout_all(uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_logout_all(uuid) to service_role;

create or replace function relay.web_lock_sessions(p_user uuid, p_id uuid, p_only boolean) returns jsonb
 language plpgsql set search_path to ''
as $function$
declare v_nodes jsonb;
begin
  with locked as (
    update relay.web_sessions set opened_at = null
     where user_id = p_user and opened_at is not null and signed_out_at is null and (p_id is null or (id = p_id) = p_only)
    returning node_id
  )
  select coalesce(jsonb_agg(node_id order by node_id), '[]'::jsonb) into v_nodes from locked;
  return v_nodes;
end;
$function$;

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
  -- 視窗名經唯一出口換成夥伴編號（只認目前的名字）：下面核對與記錄都用這一個
  v_pid := relay.partner_resolve(p_to_node, p_window_name, true);
  -- 帶夥伴編號：要是被看那台、同租戶的夥伴，而且簽進握手的視窗名換到的就是它
  if p_partner_id is not null and (relay.partner_name_on(p_to_node, p_partner_id) is null
       or v_pid is distinct from p_partner_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform public.asn_relay_term_view_expire();
  -- 同一台 T 的發起排隊做：不鎖的話，兩台 D 同時發起都會通過下面的上限檢查（打字每台 T 只能 1 個就沒用了）
  perform pg_advisory_xact_lock(hashtext('term_view_start:' || p_to_node));
  if exists (select 1 from relay.term_views where id = p_id) then
    return jsonb_build_object('error', 'bad_request');   -- session id 不能重用
  end if;
  -- D 重開後再發起同一個視窗、同一種：舊的那筆已經沒有人在用，結束它再開新的
  -- 沒帶夥伴編號時後面那個比較不成立，只看視窗名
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
  -- 記下夥伴編號（帶編號的上面已經核對過是同一個）；不是同租戶的夥伴就留空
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

create or replace function public.asn_relay_term_view_pending(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_req jsonb;
  v_act jsonb;
begin
  perform public.asn_relay_term_view_expire();
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'scope', v.scope, 'from_node', v.from_node, 'from_name', n.name, 'from_pub', k.sign_pub, 'from_platform', case when k.platform = 'android' or n.platform in ('android', 'ios') then 'android' else 'desktop' end,
      'window_name', v.window_name, 'partner_id', v.partner_id, 'topic', v.topic,
      'd_eph_pub', v.d_eph_pub, 'd_sig', v.d_sig, 'expires_s', extract(epoch from v.expires_at)::bigint) order by v.created_at), '[]'::jsonb)
    into v_req
    from relay.term_views v join relay.nodes n on n.id = v.from_node join relay.device_keys k on k.node = v.from_node
    where v.to_node = p_node and v.status = 'requested';
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'scope', v.scope, 'status', v.status, 'viewer_stale', v.viewer_seen_at < now() - interval '90 seconds')), '[]'::jsonb)
    into v_act
    from relay.term_views v
    where v.to_node = p_node and v.status in ('accepted', 'watching', 'paused');
  return jsonb_build_object('requests', v_req, 'active', v_act);
end;
$function$;
revoke all on function public.asn_relay_term_view_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_pending(text) to service_role;

delete from relay.device_keys where platform = 'web';
drop function if exists public.asn_relay_web_key_publish(uuid, uuid, text);
drop function if exists relay.web_end_views(text[]);
drop function if exists relay.web_view_version_ok(text);

commit;
