begin;

set local lock_timeout = '5s';

alter table relay.messages add column if not exists notice_code text;
alter table relay.messages add column if not exists notice_params jsonb;

create or replace function relay.notice_code_ok(p_topic text, p_code text, p_params jsonb)
 returns boolean language sql immutable set search_path to ''
as $function$
  select case
    when p_code is null then p_params is null
    when p_code !~ '^notice\.[a-z][a-z_]{0,29}\.[a-z][a-z0-9_]{0,39}$' or split_part(p_code, '.', 2) <> p_topic then false
    when p_params is null then true
    when jsonb_typeof(p_params) <> 'object' or char_length(p_params::text) > 4000 then false
    else not exists (select 1 from jsonb_each(p_params) as e(k, v)
                      where e.k !~ '^[A-Za-z][A-Za-z0-9_]{0,29}$' or jsonb_typeof(e.v) not in ('string', 'number'))
  end
$function$;
revoke all on function relay.notice_code_ok(text, text, jsonb) from public, anon, authenticated;

drop function if exists public.asn_relay_send_notice(text, text, text, integer, interval);

create or replace function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour', p_code text default null, p_params jsonb default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_kind text;
  v_recent int;
  v_res jsonb;
  v_id uuid;
  v_topics jsonb := '[]'::jsonb;
  v_agent constant text := 'ASN 通知';
  v_push_at constant int := 70;
  v_score int;
begin
  if p_topic is null or p_topic !~ '^[a-z_]{1,30}$'
     or p_limit is null or p_limit < 1 or p_limit > 1000
     or p_window is null or p_window <= interval '0' or p_window > interval '7 days' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  if not coalesce(relay.notice_code_ok(p_topic, p_code, p_params), false) then
    return jsonb_build_object('error', 'bad_code');
  end if;
  v_kind := 'notice:' || p_topic;
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  v_score := relay.notice_score(p_node, p_topic);
  if v_score < 0 then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtext('notice:' || p_node || ':' || v_kind));
  select count(distinct coalesce(fanout_id, id)) into v_recent from relay.messages
    where from_node = p_node and kind = v_kind and created_at > now() - p_window;
  if v_recent >= p_limit then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_res := public.asn_relay_send(p_node, v_agent, public.asn_person_alias(v_owner), null, p_body, null, false, null, false);
  if v_res is null or v_res ? 'error' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb, 'send', v_res);
  end if;
  v_id := nullif(coalesce(v_res ->> 'id', v_res ->> 'fanout_id'), '')::uuid;
  if v_id is null then
    raise exception 'asn_relay_send_notice: send result has no id';
  end if;
  update relay.messages set kind = v_kind, push_due = case when v_score >= v_push_at then now() end,
      notice_code = p_code, notice_params = p_params
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  v_topics := case
    when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics'
    when jsonb_typeof(v_res -> 'bell_topic') = 'string' then jsonb_build_array(v_res -> 'bell_topic')
    else '[]'::jsonb end;
  if relay.web_denied_notice(v_kind) then
    delete from relay.messages m using relay.nodes wn
      where wn.id = m.to_node and wn.kind = 'web' and m.from_node = p_node and m.kind = v_kind and (m.id = v_id or m.fanout_id = v_id);
    v_topics := coalesce((select jsonb_agg(e.t) from jsonb_array_elements_text(v_topics) as e(t)
                           where not exists (select 1 from relay.nodes wn where wn.kind = 'web' and wn.bell_topic = e.t)), '[]'::jsonb);
    v_res := v_res || jsonb_build_object('bell_topics', v_topics);
  end if;
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', v_topics, 'send', v_res);
end;
$function$;
revoke all on function public.asn_relay_send_notice(text, text, text, integer, interval, text, jsonb) from public, anon, authenticated, service_role;

create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[], p_after_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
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
      and (p_after_at is null or (m.created_at, m.id) > (p_after_at, p_after_id))
    order by m.created_at, m.id limit least(greatest(coalesce(p_limit, 50), 1), 50)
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
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end)
      || case when m.notice_code is null then '{}'::jsonb
         else jsonb_build_object('notice_code', m.notice_code, 'notice_params', coalesce(m.notice_params, '{}'::jsonb)) end order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[], timestamp with time zone, uuid, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[], timestamp with time zone, uuid, integer) to service_role;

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
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end)
      || case when m.notice_code is null then '{}'::jsonb
         else jsonb_build_object('notice_code', m.notice_code, 'notice_params', coalesce(m.notice_params, '{}'::jsonb)) end order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox_agent(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_agent(text, text, text) to service_role;

commit;
