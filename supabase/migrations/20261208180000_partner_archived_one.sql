-- #2768「夥伴有沒有被封存」的判斷收成一支函式（行為不變）。
-- 背景：同一個判斷式（這個租戶的 relay.partner_archives 有沒有一把鍵等於夥伴編號、或等於舊格式「n:節點/名字」）
--   寫在 asn_relay_list 的三個地方和 relay.group_own_partner 裡，規則一改就要改四處。
-- 做法：新增 relay.partner_archived(租戶, 夥伴編號, 舊格式鍵)，判斷只寫在這裡；上面四處改成呼叫它。
--   舊格式鍵仍由呼叫端照原樣組好傳進來（不新增收名字參數的函式）。
-- 行為：asn_relay_list 與 relay.group_own_window 的回傳和套用前逐字相同；租戶比對仍是 is not distinct from。
-- 不動：封存的寫入（asn_relay_partner_archive）、兩處自動解除封存（回報同步、寄信觸發）、
--   名單裡列出節點全部封存鍵的 archived_keys；不加欄、不改資料、不刪列；原函式的權限不變，新函式不開給用戶端。
-- 部署順序：和 20261208160000（壓縮通知文字）動的是不同函式，兩張沒有先後關係；Edge 與用戶端不用跟著改。
-- 回復：supabase/rollback/20261208180000_partner_archived_one_down.sql（兩支函式換回上一版、拿掉新函式；沒有資料要還原）
begin;

-- relay.partner_archived(uuid, text, text)（新）
create or replace function relay.partner_archived(p_tenant uuid, p_partner_id text, p_old_key text)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from relay.partner_archives a
                  where a.tenant_id is not distinct from p_tenant
                    and (a.key = p_partner_id or a.key = p_old_key));
$function$;
revoke all on function relay.partner_archived(uuid, text, text) from public, anon, authenticated;

-- asn_relay_list(uuid,boolean)（原定義：20261205140000_offline_partners_list.sql；只改三處封存判斷）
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
    'asn', coalesce((
      select jsonb_agg(jsonb_build_object('window_name', p.window_name, 'version', p.version, 'status', p.status, 'psm', p.psm, 'updated_at', p.updated_at) order by p.window_name)
      from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()
    ), '[]'::jsonb)) order by n.id), '[]'::jsonb)
  from relay.nodes n where n.status = 'active' and n.tenant_id is not distinct from p_tenant
    and (coalesce(p_include_web, false) or coalesce(n.kind, '') <> 'web');
$function$;
revoke all on function public.asn_relay_list(uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_list(uuid, boolean) to service_role;

-- relay.group_own_partner(text, uuid)（原定義：20261206130000_group_own_partner.sql；只改封存判斷）
create or replace function relay.group_own_partner(p_key text, p_tenant uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select p_key is not null
    and char_length(p_key) between 3 and 120
    and p_key !~ '^~'
    and position('~' in p_key) > 1
    and exists (
      select 1
      from relay.partners p
      join relay.nodes n on n.id = p.node
      -- 先算一次：STABLE 函式放在比對式裡，循序掃描時每一列都會重算
      where p.partner_id = (select relay.room_member_partner(p_key))
        and n.status = 'active'
        and n.tenant_id = p_tenant
        and not relay.partner_archived(p_tenant, p.partner_id, 'n:' || p.node || '/' || p.current_name));
$function$;
revoke all on function relay.group_own_partner(text, uuid) from public, anon, authenticated;

commit;
