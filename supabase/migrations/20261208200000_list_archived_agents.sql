-- #2852 名單另外列出「已封存而且視窗已關」的夥伴（archived_agents）。
-- 背景：關掉的視窗下一輪就從名單（relay.roster）消失，離線列的第二個來源又排除已封存，所以這些夥伴後台只在 archived_keys 給編號。
--   各台的「已封存」只能靠自己的本機存檔列出，電腦和手機的數字因此不一樣。
-- 做法：asn_relay_list 每台節點多一欄 archived_agents；其他欄位（含 agents、offline_agents、archived_keys）一字不改。
--   另開一欄而不是放進 offline_agents：已發出去的 App 與 asn-cli who／寄信找同名只讀前兩欄、不看 archived，放進去會被當一般夥伴。
-- 列誰：這台的夥伴、已封存、greatest(最後活動, 更新時間) 在 30 天內、不在這台名單裡；每台最多最近 50 位（自己的上限，不佔離線列那 50）。
--   名字被下一任接走的（current_name 空）用它最後用過的名字（relay.partner_names，和封存端點取名字一樣）；都沒有就不列。
--   不帶用量（收在收合的群組裡，省掉每輪的用量查詢）。
-- 不動：封存的寫入與自動解除、資料表、權限；不加欄、不改資料、不刪列。舊用戶端看不到新欄位，行為不變。
-- 部署順序：和 20261208190000 動的是不同函式，沒有先後關係；Edge 不用改（list 原樣轉出）。
-- 回復：supabase/rollback/20261208200000_list_archived_agents_down.sql（名單函式換回上一版；沒有資料要還原）
begin;

-- asn_relay_list(uuid,boolean)（原定義：20261208180000_partner_archived_one.sql；只加 archived_agents）
CREATE OR REPLACE FUNCTION public.asn_relay_list(p_tenant uuid, p_include_web boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id, 'name', n.name, 'kind', n.kind, 'machine', n.machine,
    'online', coalesce(n.last_seen_at > now() - relay.online_window(), false),
    'presence', case when n.last_seen_at > now() - relay.online_window() then 'live'
                     when n.last_seen_at > now() - interval '24 hours' then 'recent' else 'idle' end,
    'last_seen_at', n.last_seen_at,
    'last_active_at', n.last_active_at,
    'claude_mod', case when n.claude_mod is null then null else n.claude_mod || jsonb_build_object('updated_at', n.claude_mod_at) end,
    'avatar_updated_at', case when n.avatar is null then null else n.avatar_updated_at end,
    'archived_keys', coalesce((select jsonb_agg(a.key order by a.key) from relay.partner_archives a
                                where a.tenant_id is not distinct from p_tenant and a.node = n.id), '[]'::jsonb),
    'agents', coalesce((
      select jsonb_agg(jsonb_build_object('name', r.name, 'status', r.status, 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'mod_loaded', r.mod_loaded,
        'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
        'partner_id', coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end),
        'online', true,
        'last_active_at', pt.last_active_at,
        'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
        'archived', relay.partner_archived(p_tenant, pt.partner_id, 'n:' || n.id || '/' || r.name))
        || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end order by r.name)
      from relay.roster r
      left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                           where p.node = n.id and p.partner_id = coalesce(
                             (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                             relay.partner_resolve(r.node, r.name, true),
                             r.declared_partner_id)) pt on true
      left join lateral (select relay.partner_usage_json(pt.partner_id) as j) us on true
      where r.node = n.id and r.seen_at > now() - relay.online_window()
    ), '[]'::jsonb),
    'offline_agents', coalesce((
      select jsonb_agg(o.j order by o.name, o.src)
      from (
        -- 來源一：名單（relay.roster）裡離線、30 天內出現過的視窗（與上一版逐字相同）
        select r.name as name, 0 as src, jsonb_build_object('name', r.name, 'status', 'offline', 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'mod_loaded', r.mod_loaded,
          'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
          'partner_id', coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end),
          'online', false,
          'last_active_at', pt.last_active_at,
          'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
          'last_seen_at', r.seen_at,
          'archived', relay.partner_archived(p_tenant, pt.partner_id, 'n:' || n.id || '/' || r.name))
          || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end as j
        from relay.roster r
        left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                             where p.node = n.id and p.partner_id = coalesce(
                               (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                               relay.partner_resolve(r.node, r.name, true),
                               r.declared_partner_id)) pt on true
        left join lateral (select relay.partner_usage_json(pt.partner_id) as j) us on true
        where r.node = n.id and r.seen_at <= now() - relay.online_window() and r.seen_at > now() - interval '30 days'
        union all
        -- 來源二（#2729）：夥伴資料（relay.partners）裡名字不空、未封存、30 天內有活動、而且不在這台節點名單裡的已關夥伴。
        -- 名單每一輪整份重寫，關掉的視窗下一輪就從名單消失，所以只靠名單看不到它們；夥伴資料不會因為關掉視窗而消失。
        -- 最多補最近的 50 位（依最後活動或更新時間，新到舊），避免老節點一次倒出整張表；在線的在 agents，不受這個上限影響。
        -- 欄位與來源一同一格式（含 usage），畫面不用分兩種處理。
        select q.name, 1, q.j
        from (
          select p.current_name as name, jsonb_build_object('name', p.current_name, 'status', 'offline', 'cwd_label', null, 'engine', p.engine, 'detail', null, 'context_pct', null, 'mod_loaded', null,
            'kind', 'window', 'receivable', true, 'model', p.model, 'hidden', null, 'elevated', null,
            'partner_id', p.partner_id,
            'online', false,
            'last_active_at', p.last_active_at,
            'avatar_updated_at', case when p.avatar is null then null else p.avatar_updated_at end,
            'last_seen_at', greatest(p.last_active_at, p.updated_at),
            'archived', false)
            || case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end as j
          from relay.partners p
          left join lateral (select relay.partner_usage_json(p.partner_id) as j) us on true
          where p.node = n.id and p.current_name is not null
            and greatest(p.last_active_at, p.updated_at) > now() - interval '30 days'
            and not relay.partner_archived(p_tenant, p.partner_id, 'n:' || n.id || '/' || p.current_name)
            and not exists (select 1 from relay.roster r where r.node = n.id and r.seen_at > now() - interval '30 days'
                              and (r.partner_id = p.partner_id or r.declared_partner_id = p.partner_id or r.name = p.current_name))
          order by greatest(p.last_active_at, p.updated_at) desc, p.partner_id
          limit 50
        ) q
      ) o
    ), '[]'::jsonb),
    -- 已封存而且已關的夥伴（#2852）
    'archived_agents', coalesce((
      select jsonb_agg(z.j order by z.name, z.partner_id)
      from (
        select w.name, p.partner_id, jsonb_build_object('name', w.name, 'status', 'offline', 'cwd_label', null, 'engine', p.engine, 'detail', null, 'context_pct', null, 'mod_loaded', null,
          'kind', 'window', 'receivable', true, 'model', p.model, 'hidden', null, 'elevated', null,
          'partner_id', p.partner_id,
          'online', false,
          'last_active_at', p.last_active_at,
          'avatar_updated_at', case when p.avatar is null then null else p.avatar_updated_at end,
          'last_seen_at', greatest(p.last_active_at, p.updated_at),
          'archived', true) as j
        from relay.partners p
        cross join lateral (select coalesce(p.current_name, (select pn.name from relay.partner_names pn
                                                              where pn.partner_id = p.partner_id order by pn.renamed_at desc limit 1)) as name) w
        where p.node = n.id and w.name is not null
          and greatest(p.last_active_at, p.updated_at) > now() - interval '30 days'
          and relay.partner_archived(p_tenant, p.partner_id, 'n:' || n.id || '/' || p.current_name)
          and not exists (select 1 from relay.roster r where r.node = n.id and r.seen_at > now() - interval '30 days'
                            and (r.partner_id = p.partner_id or r.declared_partner_id = p.partner_id or r.name = p.current_name))
        order by greatest(p.last_active_at, p.updated_at) desc, p.partner_id
        limit 50
      ) z
    ), '[]'::jsonb),
    'asn', coalesce((
      select jsonb_agg(jsonb_build_object('window_name', p.window_name, 'version', p.version, 'status', p.status, 'psm', p.psm, 'updated_at', p.updated_at) order by p.window_name)
      from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()
    ), '[]'::jsonb)) order by n.id), '[]'::jsonb)
  from relay.nodes n where n.status = 'active' and n.tenant_id is not distinct from p_tenant
    and (coalesce(p_include_web, false) or coalesce(n.kind, '') <> 'web');
$function$;
revoke all on function public.asn_relay_list(uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_list(uuid, boolean) to service_role;

commit;
