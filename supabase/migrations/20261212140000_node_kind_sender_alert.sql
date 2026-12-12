begin;

create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (m.kind is null or m.kind not like 'sys:%')
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' or f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[]) to service_role;

create or replace function public.asn_relay_inbox_agent(p_node text, p_agent text, p_partner_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then return '[]'::jsonb; end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' or f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox_agent(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_agent(text, text, text) to service_role;

create or replace function public.asn_relay_system_alert(
  p_node text, p_room text, p_code text,
  p_signal text default null, p_program text default null, p_detail text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  c_prefix constant text := '〔系統告警〕';
  c_body_max constant integer := 500;
  c_node_limit constant integer := 12;
  c_room_limit constant integer := 30;
  v_owner uuid;
  v_kind text;
  v_name text;
  v_platform text;
  v_machine text;
  v_sentence text;
  v_label text;
  v_parts text[] := array[]::text[];
  v_x text;
  v_body text;
  v_n integer;
  v_seq bigint;
begin
  select owner_user, kind, platform, machine, name into v_owner, v_kind, v_platform, v_machine, v_name
    from relay.nodes where id = p_node and status = 'active';
  if not found or v_owner is null or not public.asn_user_owns_node(v_owner, p_node)
     or v_platform is null or v_platform not in ('linux', 'windows', 'macos') or coalesce(v_kind, '') in ('phone', 'cloud') or coalesce(v_machine, '') = '雲端代理'
     or p_room is null or relay.room_host(p_room) is distinct from v_owner then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (
       select 1 from relay.room_members rm join relay.rooms r on r.id = rm.room_id
       where rm.room_id = p_room and rm.left_at is null and r.archived_at is null
         and (rm.member = p_node or left(rm.member, char_length(p_node) + 1) = p_node || '~'))
     and relay.room_human_member(p_room, v_owner) is null then
    return jsonb_build_object('error', 'forbidden');
  end if;

  v_sentence := relay.alert_sentence(p_code);
  if v_sentence is null then
    return jsonb_build_object('error', 'unknown_code');
  end if;
  v_label := coalesce(relay.alert_clean(v_name, 40), relay.alert_clean(relay.device_label(p_node), 40), '未命名設備');
  v_x := relay.alert_clean(regexp_replace(coalesce(p_program, ''), E'^.*[/\\\\]', ''), 150);
  if v_x is not null then v_parts := v_parts || ('程式：' || v_x); end if;
  v_x := relay.alert_clean(p_signal, 60);
  if v_x is not null then v_parts := v_parts || ('訊號：' || v_x); end if;
  v_parts := v_parts || ('時間：' || to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'));
  v_x := relay.alert_clean(p_detail, 200);
  if v_x is not null then v_parts := v_parts || ('細節：' || v_x); end if;
  v_body := c_prefix || v_label || '：' || v_sentence
            || case when cardinality(v_parts) > 0 then '（' || array_to_string(v_parts, '；') || '）' else '' end;
  if char_length(v_body) > c_body_max then
    return jsonb_build_object('error', 'bad_body');
  end if;

  perform pg_advisory_xact_lock(hashtext('sys_alert:node:' || p_node));
  select count(*) into v_n from relay.room_messages
    where from_member = p_node and sys_topic is not null and at > now() - interval '1 hour';
  if v_n >= c_node_limit then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  perform pg_advisory_xact_lock(hashtext('sys_alert:room:' || p_room));
  select count(*) into v_n from relay.room_messages
    where room_id = p_room and sys_topic is not null and at > now() - interval '1 hour';
  if v_n >= c_room_limit then
    return jsonb_build_object('error', 'room_rate_limited');
  end if;

  v_seq := relay.group_system_msg(p_room, p_node, v_body);
  update relay.room_messages set sys_topic = 'alert:' || p_code where room_id = p_room and seq = v_seq;
  return jsonb_build_object('ok', true, 'seq', v_seq, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;
revoke all on function public.asn_relay_system_alert(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_system_alert(text, text, text, text, text, text) to service_role;

commit;
