-- #2479 B1 收信函式回收、寄雙方的夥伴編號；視窗收信可以用夥伴編號指定自己。
--  1. asn_relay_inbox、asn_relay_inbox_agent、asn_relay_inbox_peek 的信件物件多 to_partner_id、from_partner_id（信上沒有就是 null）。
--     值就是寄信當下記在信上的那兩欄（20261022000100），這裡不另外推算。
--  2. asn_relay_inbox_agent、asn_relay_inbox_peek、asn_relay_ack_agent 多一個選填的 p_partner_id（預設 null）：
--     沒給＝依視窗名收信，與上一版相同。
--     有給＝改依夥伴編號（視窗名參數不看）。這個編號要是呼叫節點的夥伴，不是（含不存在）回 {"error":"not_found"}；
--     ack 回整數，同樣情形回 -1。收的信見 relay.mail_of_partner。
--  只加欄位與參數：不動資料表與資料列。其他查詢條件、排序、筆數上限、security definer、search_path、權限都和上一版相同
--  （inbox 三支的上一版：20261111100000_notice_center.sql；ack_agent：20261020000200_relay_functions.sql，經 20261023040000 改名）。
--  後三支是先刪舊簽章再建新簽章（直接建會變成同名兩支、舊呼叫分不出要叫哪一支）；舊名 irori_relay_* 的轉呼叫照舊可用。
-- 部署順序：先本 migration、再 relay 函式。舊 relay 函式不帶 p_partner_id，行為不變。
-- 回復：supabase/sql/rollback/20261130300000_inbox_partner_id_down.sql
begin;

-- 這封信算不算某位夥伴的（呼叫端已限定收件節點）：信上記的收件夥伴就是他；信上沒記的，用唯一的名字解析出口
-- relay.partner_resolve 現查是不是他。信上記的是別位夥伴就不算他的。
create or replace function relay.mail_of_partner(p_to_node text, p_to_agent text, p_to_partner_id text, p_partner_id text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case
    when p_to_partner_id is not null then p_to_partner_id = p_partner_id
    else coalesce(relay.partner_resolve(p_to_node, p_to_agent) = p_partner_id, false)
  end;
$function$;
revoke all on function relay.mail_of_partner(text, text, text, text) from public, anon, authenticated;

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
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id,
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

drop function if exists public.asn_relay_inbox_agent(text, text);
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
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id,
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
revoke all on function public.asn_relay_inbox_agent(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_agent(text, text, text) to service_role;

drop function if exists public.asn_relay_inbox_peek(text, text);
create or replace function public.asn_relay_inbox_peek(p_node text, p_agent text, p_partner_id text default null)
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
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then
      return jsonb_build_object('count', 0, 'messages', '[]'::jsonb);
    end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select count(*) into v_count from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'from_node', s.from_node, 'from_agent', s.from_agent,
      'to_partner_id', s.to_partner_id, 'from_partner_id', s.from_partner_id,
      'created_at', s.created_at, 'body', left(s.body, 200),
      'kind', s.kind, 'from_owner', s.from_owner) order by s.created_at, s.id), '[]'::jsonb)
    into v_msgs from (
      select m.id, m.from_node, m.from_agent, m.to_partner_id, m.from_partner_id, m.created_at, m.body, m.kind,
        coalesce((select n.owner_user is not null and n.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id)
                    from relay.nodes n where n.id = m.from_node), false) as from_owner
      from relay.messages m
      where m.to_node = p_node and m.acked_at is null
        and case when p_partner_id is null then m.to_agent = p_agent
            else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end
      order by m.created_at, m.id limit 50
    ) s;
  return jsonb_build_object('count', v_count, 'messages', v_msgs);
end;
$function$;
revoke all on function public.asn_relay_inbox_peek(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_peek(text, text, text) to service_role;

drop function if exists public.asn_relay_ack_agent(text, text, uuid[]);
create or replace function public.asn_relay_ack_agent(p_node text, p_agent text, p_ids uuid[], p_partner_id text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then return 0; end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return -1;
  end if;
  update relay.messages m set acked_at = now()
    where m.to_node = p_node and m.id = any(p_ids) and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
revoke all on function public.asn_relay_ack_agent(text, text, uuid[], text) from public, anon, authenticated;
grant execute on function public.asn_relay_ack_agent(text, text, uuid[], text) to service_role;

commit;
