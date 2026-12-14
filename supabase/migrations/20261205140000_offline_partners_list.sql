-- #2729 升到 0.3.x 後手機名單只剩開著的夥伴：名單函式的離線列補上「已關閉的夥伴」。
-- 背景：asn_relay_list 的 offline_agents 只讀 relay.roster，而 asn_relay_roster 每次上傳都整份刪除重插，
-- 關掉的視窗下一輪就從名單消失，永遠不會出現在離線列；relay.partners（夥伴資料）卻一直留著。
-- 以前畫面看得到靠的是手機本機存檔，0.3.0 起舊格式存檔不再載入，離線夥伴與「喚醒」入口就都沒了。
-- 本張：asn_relay_list 的 offline_agents 在原本的名單離線列之外，另補 relay.partners 裡符合下列全部條件的夥伴（帶 partner_id）：
--   名字不空（null 不收）、沒封存（編號或舊格式「n:節點/名字」的封存鍵都不算）、greatest(last_active_at, updated_at) 在 30 天內
--   （與名單離線列同一個 30 天）、而且不在這台節點的名單裡（名單列的 partner_id、宣告編號或名字對得上就算已在，不重複）。
--   每台節點最多補最近的 50 位（新到舊）；名單來源的離線列不受這個上限影響；在線列走 agents，也不受影響。
--   補列帶 partner_id、名字、引擎、模型、最後活動時間、頭像時間，與名單離線列一樣有用量（usage，沒有用量就不帶）；其餘欄位照沒有資料的樣子（空值）。
-- 沒有夥伴資料可補時，整支函式的回傳與套用前逐字相同（名單離線列的條件、欄位、順序都沒動）。
-- 上一版是 20261205100000_usage_on_partner_sessions.sql（#2708 用量列，帶 usage）：本張以它為底，用量欄位原樣保留。
-- 結構不動：不加欄、不改資料、不刪列。security definer、search_path、權限照原函式。
-- 部署順序：20261204130000 → 20261205100000 → 本張；只動這一支函式，前端與電腦版不用等它。
-- 回復：supabase/rollback/20261205140000_offline_partners_list_down.sql（函式換回上一版；沒有資料要還原）
begin;

-- asn_relay_list(uuid,boolean)（原定義：20261205100000_usage_on_partner_sessions.sql）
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
        'archived', exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant
                              and (a.key = 'n:' || n.id || '/' || r.name
                                   or a.key = pt.partner_id)))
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
          'archived', exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant
                                and (a.key = 'n:' || n.id || '/' || r.name
                                     or a.key = pt.partner_id)))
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
            and not exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant
                              and (a.key = p.partner_id or a.key = 'n:' || n.id || '/' || p.current_name))
            and not exists (select 1 from relay.roster r where r.node = n.id and r.seen_at > now() - interval '30 days'
                              and (r.partner_id = p.partner_id or r.declared_partner_id = p.partner_id or r.name = p.current_name))
          order by greatest(p.last_active_at, p.updated_at) desc, p.partner_id
          limit 50
        ) q
      ) o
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
