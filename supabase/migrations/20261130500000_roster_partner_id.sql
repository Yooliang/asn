-- #2479 B2 名單每一列存夥伴編號；夥伴編號同步收各視窗宣告的編號。
--  1. relay.roster 多一欄 partner_id（可空）。舊列不回填，原樣放著。
--  2. relay.partner_resolve 多一個選填參數 p_current_only（預設 false＝與上一版相同）：true＝只認目前的名字、不看 7 天內的舊名。
--     先刪舊簽章再建新簽章（直接建會變成同名兩支、兩個參數的呼叫分不出要叫哪一支）。名字換夥伴編號仍只有這一支。
--  3. 名單列的夥伴編號由資料庫填：寫入名單列時（trigger）與夥伴資料新增、刪除、改名、換節點時（trigger）各算一次，只認目前的名字。
--     夥伴資料裡沒有這個名字的列是空的。後者重算時跳過別的交易鎖著的列（不互等），那幾列由名單下一次回報算出。
--  4. asn_relay_list 的 partner_id（與跟著它的最後活動時間、頭像時間、封存旗標）：名單列存的值只在那位夥伴是這台節點的、
--     而且目前名字就是這一列的名字時採用；其餘（沒存值、存的值過期或不屬於這台）照目前名字現查。其餘照上一版（20261123120000）。
--  5. asn_relay_partner_sync_core 的每個視窗可以多帶 partner_id（宣告這個視窗是哪位夥伴）。
--     只認：格式正確、是呼叫節點的夥伴、這一批裡只有一個視窗宣告它、那個視窗沒有因為同名或同一段對話重複而被跳過。
--     其餘情形當作沒宣告（那一筆照原本的 session、名字規則處理，不丟掉、整批照收）。
--     認的視窗先處理；沒宣告的視窗不會用 session 拿走別人宣告的夥伴。
--     這一批有認得的宣告時，每個處理到的視窗帶的對話只留在它那位夥伴身上：同節點其他夥伴還沒結束的這段對話紀錄
--     （partner_sessions）標成結束、目前對話是它的清空。不刪列。
--     規則 1（用 session 認人）的排序改為：這段紀錄還沒結束的優先，其次結束時間最近的，再來才是更新時間（上一版只看更新時間）。
--     同節點只有一位記著這段對話、或記著的每一位都還沒結束時，結果與上一版相同；其餘沒有任何認得的宣告時的行為也與
--     上一版（20261129500000）相同。
--  6. relay.mail_of_partner：信上沒記收件夥伴、而收件名或要比的夥伴編號是空的，直接回 false、不查名字。結果與上一版相同。
-- 結構只加欄位、參數、函式與 trigger：不改主鍵、不刪欄、套用時不轉換、不刪任何既有資料。security definer、search_path、權限照原函式。
-- 部署順序：先本 migration、再 relay 函式。舊 relay 函式不轉 partner_id，行為與現在相同。
-- 回復：supabase/sql/rollback/20261130500000_roster_partner_id_down.sql（要在 20261130300000 的回復檔之前跑）
begin;

alter table relay.roster add column if not exists partner_id text;

drop function if exists relay.partner_resolve(text, text);
-- 名字 → 夥伴 ID：目前的名字優先；其次是 7 天內改掉的舊名（轉寄期；p_current_only 為 true 時不看舊名）。找不到回空
create or replace function relay.partner_resolve(p_node text, p_name text, p_current_only boolean default false)
 returns text
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(
    (select p.partner_id from relay.partners p where p.node = p_node and p.current_name = p_name),
    (select n.partner_id from relay.partner_names n join relay.partners p on p.partner_id = n.partner_id
       where not p_current_only and p.node = p_node and n.name = p_name and n.renamed_at > now() - interval '7 days'
       order by n.renamed_at desc, n.partner_id limit 1));
$function$;
revoke all on function relay.partner_resolve(text, text, boolean) from public, anon, authenticated;
grant execute on function relay.partner_resolve(text, text, boolean) to service_role;

create or replace function relay.mail_of_partner(p_to_node text, p_to_agent text, p_to_partner_id text, p_partner_id text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case
    when p_to_partner_id is not null then p_to_partner_id = p_partner_id
    when p_partner_id is null or p_to_agent is null or p_to_agent = '' then false
    else coalesce(relay.partner_resolve(p_to_node, p_to_agent) = p_partner_id, false)
  end;
$function$;
revoke all on function relay.mail_of_partner(text, text, text, text) from public, anon, authenticated;

-- 寫入名單列時填夥伴編號（只認目前的名字）
create or replace function relay.roster_fill_partner()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  new.partner_id := relay.partner_resolve(new.node, new.name, true);
  return new;
end;
$function$;
revoke all on function relay.roster_fill_partner() from public, anon, authenticated;

drop trigger if exists roster_fill_partner on relay.roster;
create trigger roster_fill_partner before insert on relay.roster
  for each row execute function relay.roster_fill_partner();

-- 一台節點的名單列重算夥伴編號。鎖著的列跳過（名單回報正在整批換列時不互等）
create or replace function relay.roster_refresh_partners(p_node text)
 returns void
 language sql
 security definer
 set search_path to ''
as $function$
  -- 先鎖並算好（materialized：這一段只跑一次），再更新
  with x as materialized (
    select s.ctid as row_id, relay.partner_resolve(s.node, s.name, true) as pid
      from relay.roster s where s.node = p_node for update skip locked)
  update relay.roster r set partner_id = x.pid
    from x
    where r.ctid = x.row_id and r.node = p_node and r.partner_id is distinct from x.pid;
$function$;
revoke all on function relay.roster_refresh_partners(text) from public, anon, authenticated;

create or replace function relay.partners_refresh_roster()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  -- 名單列上的夥伴編號是附帶資料：重算失敗不擋夥伴資料的寫入（下一次名單回報會再算）
  begin
    if tg_op <> 'INSERT' then
      perform relay.roster_refresh_partners(old.node);
    end if;
    if tg_op = 'INSERT' then
      perform relay.roster_refresh_partners(new.node);
    elsif tg_op = 'UPDATE' then
      if new.node is distinct from old.node then
        perform relay.roster_refresh_partners(new.node);
      end if;
    end if;
  exception when others then
    raise warning '名單夥伴編號重算失敗 sqlstate=%', sqlstate;
  end;
  return null;
end;
$function$;
revoke all on function relay.partners_refresh_roster() from public, anon, authenticated;

drop trigger if exists partners_refresh_roster on relay.partners;
create trigger partners_refresh_roster after insert or delete or update of current_name, node on relay.partners
  for each row execute function relay.partners_refresh_roster();

-- asn_relay_list(uuid,boolean)（原定義：20261123120000_online_window.sql）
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
        'partner_id', pt.partner_id, 'online', true,
        'last_active_at', pt.last_active_at,
        'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
        'archived', exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant
                              and (a.key = 'n:' || n.id || '/' || r.name
                                   or a.key = pt.partner_id))) order by r.name)
      from relay.roster r
      left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                           where p.node = n.id and p.partner_id = coalesce(
                             (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                             relay.partner_resolve(r.node, r.name, true))) pt on true
      where r.node = n.id and r.seen_at > now() - relay.online_window()
    ), '[]'::jsonb),
    'offline_agents', coalesce((
      select jsonb_agg(jsonb_build_object('name', r.name, 'status', 'offline', 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct, 'mod_loaded', r.mod_loaded,
        'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated,
        'partner_id', pt.partner_id, 'online', false,
        'last_active_at', pt.last_active_at,
        'avatar_updated_at', case when pt.avatar is null then null else pt.avatar_updated_at end,
        'last_seen_at', r.seen_at,
        'archived', exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant
                              and (a.key = 'n:' || n.id || '/' || r.name
                                   or a.key = pt.partner_id))) order by r.name)
      from relay.roster r
      left join lateral (select p.partner_id, p.last_active_at, p.avatar, p.avatar_updated_at from relay.partners p
                           where p.node = n.id and p.partner_id = coalesce(
                             (select s.partner_id from relay.partners s where s.partner_id = r.partner_id and s.node = n.id and s.current_name = r.name),
                             relay.partner_resolve(r.node, r.name, true))) pt on true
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

-- asn_relay_partner_sync_core(text,jsonb)（原定義：20261129500000_partner_sync_rename_dup_names.sql）
CREATE OR REPLACE FUNCTION public.asn_relay_partner_sync_core(p_node text, p_windows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant uuid;
  v_dup_names text[];
  v_dup_sess text[];
  w record;
  v_pid text;
  v_p relay.partners%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_released text[] := array[]::text[];
  v_claimed text[] := array[]::text[];
  v_result jsonb;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_windows is null or jsonb_typeof(p_windows) <> 'array' or jsonb_array_length(p_windows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- #2505：名字不合規則的那一筆只丟那一筆（規則與改之前相同），其餘照收；之後的處理都只看收下來的 p_windows
  select coalesce(jsonb_agg(c.v order by c.ord) filter (where c.reason is null), '[]'::jsonb),
         coalesce(jsonb_agg(case when jsonb_typeof(c.v->'name') = 'string' then left(c.v->>'name', 80) else '' end order by c.ord) filter (where c.reason is not null and c.reason <> 'released'), '[]'::jsonb),
         coalesce(array_agg(distinct c.v->>'session_id') filter (where c.reason is not null and jsonb_typeof(c.v) = 'object'
                    and jsonb_typeof(c.v->'session_id') = 'string' and (c.v->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$'), array[]::text[])
    into p_windows, v_dropped, v_released
    from (select a.v, a.ord,
                 case when jsonb_typeof(a.v) = 'object' and a.v->>'released' = 'true' then 'released'
                      when jsonb_typeof(a.v) <> 'object' then 'not_object'
                      when jsonb_typeof(a.v->'name') is distinct from 'string' then 'bad_name'
                      when char_length(a.v->>'name') not between 1 and 60 then 'bad_length'
                      when (a.v->>'name') ~ '[[:cntrl:]]' then 'control_char'
                 end as reason
            from jsonb_array_elements(p_windows) with ordinality as a(v, ord)) c;
  -- dropped 最多 20 筆（依原順序）
  select coalesce(jsonb_agg(d.x order by d.o), '[]'::jsonb) into v_dropped
    from (select e.x, e.o from jsonb_array_elements(v_dropped) with ordinality as e(x, o) order by e.o limit 20) d;

  -- 同一個節點的同步一次一個（避免兩次回報互相搶著建夥伴）
  perform pg_advisory_xact_lock(hashtext('partner_sync:' || p_node));
  select tenant_id into v_tenant from relay.nodes where id = p_node;

  -- 被丟掉那幾位（帶合規對話編號的）佔著位子：讓出現名（記成舊名），同名的新視窗才不會被當成「同名＝同一位」接走它的編號。
  -- 這一輪收下的條目裡也有的對話編號不讓出；沒有夥伴正在用的對話編號（新的或沒記錄的）什麼都不做。重複上傳時現名已經是空的，不會再記
  select coalesce(array_agg(r), array[]::text[]) into v_released from unnest(v_released) r
    where not exists (select 1 from jsonb_array_elements(p_windows) a where a->>'session_id' = r);
  if array_length(v_released, 1) is not null then
    with tgt as (
      select p.partner_id, p.current_name as old_name from relay.partners p
        where p.node = p_node and p.current_name is not null and p.current_session = any (v_released)
        for update of p),
    upd as (
      update relay.partners p set current_name = null, updated_at = now()
        from tgt where p.partner_id = tgt.partner_id
        returning tgt.partner_id, tgt.old_name),
    bump as (
      -- #2558：同一位同名有多列舊名紀錄時，只更新最新那一筆（否則同一個 now() 撞主鍵）
      update relay.partner_names n set renamed_at = now()
        from upd where n.partner_id = upd.partner_id and n.name = upd.old_name
          and n.renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = n.partner_id and m.name = n.name)
        returning n.partner_id)
    insert into relay.partner_names (partner_id, name)
      select u.partner_id, u.old_name from upd u where u.partner_id not in (select partner_id from bump);
  end if;

  -- 規則 4：同名（或同 session）出現兩次的視窗不處理
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_names from (
    select a->>'name' as n from jsonb_array_elements(p_windows) a group by 1 having count(*) > 1) s;
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_sess from (
    select a->>'session_id' as n from jsonb_array_elements(p_windows) a
    where (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' group by 1 having count(*) > 1) s;

  -- #2479 B2：認得的宣告。只認格式正確、整批只宣告一次、宣告它的視窗沒被規則 4 跳過、而且是呼叫節點夥伴的編號；其餘當沒宣告
  select coalesce(array_agg(c.pid), array[]::text[]) into v_claimed from (
    select a->>'partner_id' as pid from jsonb_array_elements(p_windows) a
      where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$'
      group by 1
      having count(*) = 1
         and bool_and(not ((a->>'name') = any(v_dup_names)) and not coalesce((a->>'session_id') = any(v_dup_sess), false))) c
    where exists (select 1 from relay.partners p where p.partner_id = c.pid and p.node = p_node);

  for w in
    select a->>'name' as name,
           case when (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' then a->>'session_id' end as sess,
           case when (a->>'engine') ~ '^[a-z][a-z0-9_-]{0,19}$' then a->>'engine' end as engine,
           left(nullif(btrim(coalesce(a->>'model', '')), ''), 60) as model,
           case when (a->>'partner_id') = any(v_claimed) then a->>'partner_id' end as claim
    from jsonb_array_elements(p_windows) with ordinality as t(a, ord)
    -- 有認得宣告的先處理（它們的名字先定下來，沒宣告的才不會依名字接走）；沒有任何宣告時就是原本的順序
    order by coalesce((a->>'partner_id') = any(v_claimed), false) desc, ord
  loop
    if w.name = any(v_dup_names) or (w.sess is not null and w.sess = any(v_dup_sess)) then
      continue;
    end if;
    -- 規則 0：認得的宣告就是這位夥伴
    v_pid := w.claim;

    -- 規則 1：先看 session（同 session ＝同一位夥伴，名字變了就是改名）；被別的視窗宣告走的夥伴不算
    if v_pid is null and w.sess is not null then
      select p.partner_id into v_pid
        from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
        where s.session_id = w.sess and p.node = p_node and p.partner_id <> all (v_claimed)
        -- 同節點有多位記著這段對話時：還沒結束的優先，其次結束時間最近的（最後持有的那位），再來才看更新時間
        order by s.ended_at desc nulls first, p.updated_at desc, p.partner_id limit 1;
    end if;
    if v_pid is not null then
      select * into v_p from relay.partners where partner_id = v_pid for update;
      if v_p.current_name is distinct from w.name then
        -- 這個名字若還掛在另一位夥伴身上（對方已經換 session 離開了），讓出來並記成對方的舊名
        -- 舊名紀錄去重：已經有同一位的同一個舊名就更新時間，不再多插一筆
        -- #2558：同名有多列時只更新最新那一筆（否則同一個 now() 撞主鍵）
        with d as (
          update relay.partners set current_name = null, updated_at = now()
            where node = p_node and current_name = w.name and partner_id <> v_pid
            returning partner_id),
        bump as (
          update relay.partner_names n set renamed_at = now()
            from d where n.partner_id = d.partner_id and n.name = w.name
              and n.renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = n.partner_id and m.name = n.name)
            returning n.partner_id)
        insert into relay.partner_names (partner_id, name) select d.partner_id, w.name from d where d.partner_id not in (select partner_id from bump);
        if v_p.current_name is not null then
          update relay.partner_names set renamed_at = now() where partner_id = v_pid and name = v_p.current_name
            and renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = v_pid and m.name = v_p.current_name);
          if not found then
            insert into relay.partner_names (partner_id, name) values (v_pid, v_p.current_name);
          end if;
        end if;
        update relay.partners set current_name = w.name, updated_at = now() where partner_id = v_pid;
      end if;
    else
      -- 規則 2：名字相同 → 同一位夥伴；session 換了就記一次交接
      select * into v_p from relay.partners where node = p_node and current_name = w.name for update;
      if found then
        v_pid := v_p.partner_id;
      else
        -- 規則 3：名字和 session 都對不上 → 新夥伴
        v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
        insert into relay.partners (partner_id, tenant_id, node, current_name, current_session, engine, model)
          values (v_pid, v_tenant, p_node, w.name, w.sess, w.engine, w.model);
        if w.sess is not null then
          insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess);
        end if;
        v_p := null;
      end if;
    end if;

    -- 已存在的夥伴：session 變了（含舊 session 被接回來）＝交接；沒帶 session（舊橋、未知）就不動
    if v_p.partner_id is not null and w.sess is not null and v_p.current_session is distinct from w.sess then
      update relay.partner_sessions set ended_at = now()
        where partner_id = v_pid and ended_at is null and session_id <> w.sess;
      insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess)
        on conflict (partner_id, session_id) do update set ended_at = null;
      update relay.partners set current_session = w.sess, updated_at = now() where partner_id = v_pid;
      delete from relay.partner_sessions s
        where s.partner_id = v_pid and s.ended_at is not null and s.session_id not in (
          select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_pid
          order by s2.started_at desc, s2.session_id limit 50);
    end if;

    -- #2479 B2：這一批有認得的宣告時，一段對話只留在這一位身上（宣告可以讓視窗落到原本沒記著這段對話的夥伴）。
    -- 同節點其他夥伴還沒結束的這段紀錄標成結束（不刪列；規則 1 的排序讓還沒結束的那位優先）。
    -- 他們的目前對話若是這段也清掉（喚醒用的是這一欄）。不碰 updated_at。沒有任何認得的宣告時不做
    if w.sess is not null and cardinality(v_claimed) > 0 then
      update relay.partner_sessions s set ended_at = now() from relay.partners p
        where s.partner_id = p.partner_id and p.node = p_node and s.session_id = w.sess and s.ended_at is null and p.partner_id <> v_pid;
      update relay.partners set current_session = null
        where node = p_node and current_session = w.sess and partner_id <> v_pid;
    end if;

    -- 引擎與模型有帶且不同才更新；其餘只在超過 1 分鐘沒動時碰一下 updated_at（重複回報不產生寫入）
    update relay.partners set engine = coalesce(w.engine, engine), model = coalesce(w.model, model), updated_at = now()
      where partner_id = v_pid
        and (engine is distinct from coalesce(w.engine, engine) or model is distinct from coalesce(w.model, model)
             or updated_at < now() - interval '1 minute');

    v_out := v_out || jsonb_build_array(jsonb_build_object('name', w.name, 'partner_id', v_pid));
  end loop;
  v_result := jsonb_build_object('partners', v_out);
  if jsonb_array_length(v_dropped) > 0 then
    v_result := v_result || jsonb_build_object('dropped', v_dropped);
  end if;
  return v_result;
end;
$function$;

commit;
