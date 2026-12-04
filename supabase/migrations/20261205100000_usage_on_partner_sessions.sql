-- #2708 用量列的後台：每位夥伴的對話用量（token 數）由電腦端回報、後台存起來，名單函式帶給畫面。
--  1. relay.partner_sessions 只加可空欄位（不改主鍵、不刪欄、套用時不轉換、不刪任何既有資料）：
--     usage_new（新送出：輸入加快取建立）、usage_out（輸出）、usage_cache_read（快取讀取）、usage_sub（其中子代理）、usage_compact（壓縮次數）、
--     usage_node（算這份用量的電腦）、usage_at（電腦算出的時間點）、usage_seen_at（後台最後一次寫入的時間）。
--     對話編號（session_id）就是對話記錄檔 <session>.jsonl 的檔名，與這張表原有的 session_id 相同。
--  2. 新函式 asn_relay_partner_usage_put(p_node, p_rows)：節點取自金鑰（Edge 傳 me.id，函式只認 active 節點）、只准寫自己節點的夥伴；
--     整批先檢查（要是陣列、最多 100 列）；一列一列檢查，壞的那一列只丟那一列（不丟例外），回 dropped（列數）與 dropped_reasons（原因代碼）；
--     電腦只報相對秒數 age_s，後台用自己的 now() 換成 usage_at；數字有變、換了電腦、或距上次寫入超過 10 分鐘才更新（usage_seen_at 照這個規則更新）。
--     權限、security definer、search_path 全部照 asn_relay_read_sync 等既有同類函式（只給 service_role）。
--  3. 內部函式 relay.partner_usage_json(partner_id)：算一位夥伴的 usage 物件（here＝本視窗新送出加輸出、cache_read、sub、compact、
--     before＝這位夥伴之前各視窗的新送出加輸出合計、age_s＝後台現在減 usage_at 的秒數、device＝usage_node 對應的電腦名、total＝here 加 before）；
--     目前視窗那一列沒有用量就回空，名單就不帶 usage。
--  4. asn_relay_list：每位夥伴列（在線與離線都是）多帶 usage；其餘一個字都不變（上一版：20261204120000_roster_declared_partner_id.sql）。
--     舊版用戶端會略過多出來的欄位；舊版電腦不回報用量時整支行為與套用前相同。
-- 部署順序：先本 migration、再 relay 函式。電腦端先上而後台還沒套用時，Edge 附帶呼叫找不到函式只記警告、不擋夥伴同步。
-- 回復：supabase/rollback/20261205100000_usage_on_partner_sessions_down.sql（名單函式換回上一版、兩支新函式刪掉；欄位與已存的用量保留）
begin;

alter table relay.partner_sessions
  add column if not exists usage_new bigint,
  add column if not exists usage_out bigint,
  add column if not exists usage_cache_read bigint,
  add column if not exists usage_sub bigint,
  add column if not exists usage_compact integer,
  add column if not exists usage_node text,
  add column if not exists usage_at timestamptz,
  add column if not exists usage_seen_at timestamptz;

create or replace function public.asn_relay_partner_usage_put(p_node text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_reason text;
  v_reasons jsonb := '[]'::jsonb;
  v_written int := 0;
  v_same int := 0;
  v_new bigint;
  v_out bigint;
  v_cache bigint;
  v_sub bigint;
  v_compact integer;
  v_age numeric;
  v_n int;
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 一列一列檢查：壞的那一列只丟那一列（記下原因代碼），好的照寫。欄位缺少時 jsonb_typeof 是 null，
  -- 所以用 coalesce 與 case 逐層判斷（缺欄位也算壞格式）；數字轉型一定在型別確認之後
  for m in select * from jsonb_array_elements(p_rows) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'session_id'), '') <> 'string' or (m->>'session_id') !~ '^[A-Za-z0-9_-]{8,80}$' then 'bad_session'
      when coalesce(jsonb_typeof(m->'new_tokens'), '') <> 'number' or (m->>'new_tokens')::numeric not between 0 and 1000000000000 then 'bad_new'
      when coalesce(jsonb_typeof(m->'output_tokens'), '') <> 'number' or (m->>'output_tokens')::numeric not between 0 and 1000000000000 then 'bad_output'
      when coalesce(jsonb_typeof(m->'cache_read_tokens'), '') <> 'number' or (m->>'cache_read_tokens')::numeric not between 0 and 1000000000000 then 'bad_cache_read'
      when coalesce(jsonb_typeof(m->'sub_tokens'), '') <> 'number' or (m->>'sub_tokens')::numeric not between 0 and 1000000000000 then 'bad_sub'
      when coalesce(jsonb_typeof(m->'compact'), '') <> 'number' or (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'
      when coalesce(jsonb_typeof(m->'age_s'), '') <> 'number' or (m->>'age_s')::numeric not between 0 and 604800 then 'bad_age'
      else null
    end;
    if v_reason is null then
      v_new := floor((m->>'new_tokens')::numeric);
      v_out := floor((m->>'output_tokens')::numeric);
      v_cache := floor((m->>'cache_read_tokens')::numeric);
      v_sub := floor((m->>'sub_tokens')::numeric);
      v_compact := floor((m->>'compact')::numeric);
      v_age := (m->>'age_s')::numeric;
      -- 只更新這台節點自己的夥伴；數字有變、換了電腦、從沒寫過或距上次寫入超過 10 分鐘才寫
      update relay.partner_sessions s
         set usage_new = v_new, usage_out = v_out, usage_cache_read = v_cache, usage_sub = v_sub, usage_compact = v_compact,
             usage_node = p_node, usage_at = now() - make_interval(secs => v_age::double precision), usage_seen_at = now()
        from relay.partners p
       where p.partner_id = s.partner_id and p.node = p_node and s.session_id = m->>'session_id'
         and (s.usage_seen_at is null or s.usage_seen_at < now() - interval '10 minutes'
              or s.usage_node is distinct from p_node
              or s.usage_new is distinct from v_new or s.usage_out is distinct from v_out
              or s.usage_cache_read is distinct from v_cache or s.usage_sub is distinct from v_sub
              or s.usage_compact is distinct from v_compact);
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_written := v_written + 1;
      elsif exists (select 1 from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
                     where p.node = p_node and s.session_id = m->>'session_id') then
        v_same := v_same + 1;
      else
        v_reason := 'no_partner';
      end if;
    end if;
    if v_reason is not null then
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'written', v_written, 'unchanged', v_same)
    || case when jsonb_array_length(v_reasons) > 0
         then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
         else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_partner_usage_put(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_usage_put(text, jsonb) to service_role;

-- 內部函式：只給名單函式（security definer）呼叫，不開放任何角色
create or replace function relay.partner_usage_json(p_partner text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object(
           'here', c.usage_new + c.usage_out,
           'cache_read', c.usage_cache_read,
           'sub', c.usage_sub,
           'compact', c.usage_compact,
           'before', b.v,
           'age_s', greatest(0, floor(extract(epoch from now() - c.usage_at)))::bigint,
           'device', coalesce(nd.name, c.usage_node),
           'total', c.usage_new + c.usage_out + b.v)
    from relay.partner_sessions c
    join relay.partners p on p.partner_id = c.partner_id and p.current_session = c.session_id
    left join relay.nodes nd on nd.id = c.usage_node
    cross join lateral (select coalesce(sum(coalesce(o.usage_new, 0) + coalesce(o.usage_out, 0)), 0)::bigint as v
                          from relay.partner_sessions o
                         where o.partner_id = c.partner_id and o.session_id <> c.session_id and o.usage_at is not null) b
   where c.partner_id = p_partner and c.usage_at is not null;
$function$;
revoke all on function relay.partner_usage_json(text) from public, anon, authenticated;

-- asn_relay_list(uuid,boolean)（原定義：20261204120000_roster_declared_partner_id.sql）；每位夥伴列多一個 usage（沒用量就不帶）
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
      select jsonb_agg(jsonb_build_object('name', r.name, 'status', 'offline', 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'mod_loaded', r.mod_loaded,
        'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
        'partner_id', coalesce(pt.partner_id, case when not exists (select 1 from relay.partners x where x.partner_id = r.declared_partner_id) then r.declared_partner_id end),
        'online', false,
        'last_active_at', pt.last_active_at,
        'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
        'last_seen_at', r.seen_at,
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
      where r.node = n.id and r.seen_at <= now() - relay.online_window() and r.seen_at > now() - interval '30 days'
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
