-- 回復 20261130300000_inbox_partner_id.sql：四支函式換回上一版
--  （inbox 三支逐字取自 20261111100000_notice_center.sql；ack_agent 逐字取自 20261020000200_relay_functions.sql，函式名照 20261023040000 改名），
--  拿掉 relay.mail_of_partner。資料表與資料列沒有改過，這裡也不動。
-- 順序：先把 relay 函式換回舊版，再套本檔（新版 relay 函式帶 p_partner_id 呼叫舊簽章會失敗；沒帶夥伴編號的呼叫不受影響）。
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
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[]) to service_role;

drop function if exists public.asn_relay_inbox_agent(text, text, text);
create or replace function public.asn_relay_inbox_agent(p_node text, p_agent text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  if p_agent is null or p_agent = '' then return '[]'::jsonb; end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.to_agent = p_agent and m.acked_at is null
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox_agent(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_agent(text, text) to service_role;

drop function if exists public.asn_relay_inbox_peek(text, text, text);
create or replace function public.asn_relay_inbox_peek(p_node text, p_agent text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_count integer;
  v_msgs jsonb;
begin
  if p_agent is null or p_agent = '' then
    return jsonb_build_object('count', 0, 'messages', '[]'::jsonb);
  end if;
  select count(*) into v_count from relay.messages m
    where m.to_node = p_node and m.to_agent = p_agent and m.acked_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'from_node', s.from_node, 'from_agent', s.from_agent,
      'created_at', s.created_at, 'body', left(s.body, 200),
      'kind', s.kind, 'from_owner', s.from_owner) order by s.created_at, s.id), '[]'::jsonb)
    into v_msgs from (
      select m.id, m.from_node, m.from_agent, m.created_at, m.body, m.kind,
        coalesce((select n.owner_user is not null and n.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id)
                    from relay.nodes n where n.id = m.from_node), false) as from_owner
      from relay.messages m
      where m.to_node = p_node and m.to_agent = p_agent and m.acked_at is null
      order by m.created_at, m.id limit 50
    ) s;
  return jsonb_build_object('count', v_count, 'messages', v_msgs);
end;
$function$;
revoke all on function public.asn_relay_inbox_peek(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_peek(text, text) to service_role;

drop function if exists public.asn_relay_ack_agent(text, text, uuid[], text);
CREATE OR REPLACE FUNCTION public.asn_relay_ack_agent(p_node text, p_agent text, p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if p_agent is null or p_agent = '' then return 0; end if;
  update relay.messages set acked_at = now()
    where to_node = p_node and to_agent = p_agent and id = any(p_ids) and acked_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
revoke all on function public.asn_relay_ack_agent(text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_ack_agent(text, text, uuid[]) to service_role;

drop function if exists relay.mail_of_partner(text, text, text, text);

commit;
