-- #2479 B8 節點信箱可以照夥伴編號、照信件編號排除。
--  asn_relay_inbox 多兩個選填參數（預設 null）；排除的信這一頁不回、也不標成已送達，不確認、不改資料。
--     p_exclude_partners：算這幾位夥伴的信不回。只認呼叫節點、同租戶的夥伴；其餘那幾個略過，別的照常排除。
--       算不算某位夥伴的只問 relay.mail_of_partner（信上記了收件夥伴就照它；沒記的經名字解析出口現查）。
--     p_exclude_ids：這幾封信不回（給用戶端認不出收件夥伴、先留著的信）。清單裡的空值不看。
--     原本的 p_exclude_agents 照舊；三種排除可以同時給，符合任一種就不回。
--  先刪舊簽章再建新簽章（直接建會變成同名兩支、舊呼叫分不出要叫哪一支）；舊名 irori_relay_inbox 的轉呼叫照舊可用。
--  只加參數：不動資料表與資料列。其他查詢條件、排序、筆數上限、回傳欄位、security definer、search_path、權限都和上一版相同
--  （上一版：20261130300000_inbox_partner_id.sql）。
-- 部署順序：先本 migration、再 relay 函式。舊 relay 函式不帶新參數，行為不變。
-- 回復：supabase/sql/rollback/20261201100000_inbox_exclude_partners_down.sql（要在 20261130500000、20261130300000 與更早各支的回復檔之前跑）
begin;

drop function if exists public.asn_relay_inbox(text, text[]);
create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[], p_exclude_partners text[] DEFAULT NULL::text[], p_exclude_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
  v_partners text[];
begin
  -- 要排除的夥伴編號先核對歸屬；一個都不認得就是空值（不照夥伴排除）
  select array_agg(p.partner_id) into v_partners
    from relay.partners p join relay.nodes n on n.id = p.node
    where p.partner_id = any(p_exclude_partners) and p.node = p_node and p.tenant_id is not distinct from n.tenant_id;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
      and (p_exclude_ids is null or not (m.id = any(array_remove(p_exclude_ids, null))))
      -- 第一個條件只是少問幾次：信上記了別位夥伴的，mail_of_partner 一定回 false
      and (v_partners is null or not exists (select 1 from unnest(v_partners) as x(pid)
        where (m.to_partner_id is null or m.to_partner_id = x.pid)
          and relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, x.pid)))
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
revoke all on function public.asn_relay_inbox(text, text[], text[], uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[], text[], uuid[]) to service_role;

commit;
