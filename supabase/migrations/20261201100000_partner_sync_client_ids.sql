-- #2479：夥伴編號改由電腦發，後台照收照存、不替電腦認人。換 asn_relay_partner_sync_core 與 asn_relay_partner_succeed
-- 的本體（簽章不變），relay.partner_handovers 多一欄 replaced_id。
-- 夥伴同步：
--  1. 視窗帶 partner_id（電腦發的）：這台已有的就是那一位；沒有任何人用過的就用它建夥伴；
--     指定接班併掉的編號改用接班後那一位，回應那一列多 replaced（原本送來的編號），電腦端照著換；
--     屬於別台設備（含別帳號）的不收，列在回應的 refused，電腦端換一個新編號。
--  2. 整批名單沒有任何一列帶合法的 partner_id（舊版電腦、沒有電腦程式的連線方式）：照上一版（20261130800000 不帶序號的做法）認人——
--     先看對話編號，再看名字（名字相同＝同一位，換了對話記一次交接），都認不到才由後台發；
--     沒有對話編號的視窗（包含 ASN 自己的視窗）一樣建夥伴、回編號。等電腦版普及後再拿掉這一段。
--     整批裡只要有任何一列帶合法的 partner_id（新版電腦）：沒帶的列帶對話編號的照對話認、認不到由後台發，沒帶對話編號的略過，不用名字認人。
--     「有沒有帶」看收到的整份名單（過濾之前）；partner_id 的格式要對（p_ 加 20 個小寫十六進位字元）才算帶。
--  3. 帶 partner_id 的列帶對話編號時，那段對話只留在這一位身上（這台其他夥伴還沒結束的紀錄標成結束，不刪列）。
--  4. 同一批裡同名、同一段對話、同一個 partner_id 出現兩次的列整組略過。
--  5. 名字照舊只是顯示與寄信位址：這一位要拿的名字掛在別位身上時，對方讓出並記成舊名（不刪列）。
--  6. 兩台不同節點同時用同一個還沒人用過的編號建夥伴：整批的編號先按固定順序加鎖（交易結束才放），後到的等先到的提交後
--     看到那位夥伴、列在 refused，不會撞主鍵回 500。
-- seq、new_partner、new_key 不再讀。relay.partners 的 new_key 欄與索引保留不動（不刪欄位），本函式不讀不寫。
-- 指定接班：併掉的那個編號記在接班紀錄的 replaced_id，原本指向它的紀錄改指接班後那一位；其餘不變。
-- 套用時不轉換、不刪任何既有資料列。security definer、search_path 照原函式，權限沿用（create or replace）。
-- 部署順序：先本 migration、再 relay 函式。
-- 回復：supabase/sql/rollback/20261201100000_partner_sync_client_ids_down.sql
begin;

alter table relay.partner_handovers add column if not exists replaced_id text;
create index if not exists partner_handovers_replaced_idx on relay.partner_handovers (replaced_id) where replaced_id is not null;

-- asn_relay_partner_sync_core(text,jsonb)（原定義：20261130800000_partner_sync_seq_states.sql）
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
  v_dup_ids text[];
  v_sent text[];
  w record;
  v_pid text;
  v_p relay.partners%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_released text[] := array[]::text[];
  v_used text[] := array[]::text[];
  v_result jsonb;
  v_new boolean;
  v_replaced text;
  v_legacy boolean;
  v_lock integer;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_windows is null or jsonb_typeof(p_windows) <> 'array' or jsonb_array_length(p_windows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 整份名單（過濾之前）沒有任何一列帶合法的 partner_id＝舊版電腦的名單：下面照上一版的做法認人
  v_legacy := not exists (select 1 from jsonb_array_elements(p_windows) a where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$');
  -- #2505：名字不合規則的那一筆只丟那一筆，其餘照收；之後的處理都只看收下來的 p_windows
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
  -- 兩台不同節點同時拿同一個還沒人用過的編號建夥伴時，後到的等先到的提交，再往下看到那位夥伴（走 refused），不撞主鍵。
  -- 整批的編號先按固定順序全部鎖好、再處理任何一列（兩批各帶幾個同樣的編號也不會互等）
  for v_lock in
    select distinct hashtext('partner_id:' || (a->>'partner_id')) from jsonb_array_elements(p_windows) a
      where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' order by 1
  loop
    perform pg_advisory_xact_lock(v_lock);
  end loop;

  -- 被丟掉那幾位（帶合規對話編號的）讓出現名（記成舊名），同名的新視窗才拿得到名字、寄給那個名字的信不會到舊的那位。
  -- 這一輪收下的條目裡也有的對話編號不讓出；沒有夥伴正在用的對話編號什麼都不做。重複上傳時現名已經是空的，不會再記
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

  -- 規則 4：同名、同一段對話、同一個編號出現兩次的列不處理
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_names from (
    select a->>'name' as n from jsonb_array_elements(p_windows) a group by 1 having count(*) > 1) s;
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_sess from (
    select a->>'session_id' as n from jsonb_array_elements(p_windows) a
    where (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' group by 1 having count(*) > 1) s;
  select coalesce(array_agg(s.n), array[]::text[]) into v_dup_ids from (
    select a->>'partner_id' as n from jsonb_array_elements(p_windows) a
    where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' group by 1 having count(*) > 1) s;
  -- 這一批裡有列指名的夥伴：沒帶編號的列不能照對話拿走他
  select coalesce(array_agg(a->>'partner_id'), array[]::text[]) into v_sent
    from jsonb_array_elements(p_windows) a where (a->>'partner_id') ~ '^p_[0-9a-f]{20}$';

  for w in
    select a->>'name' as name,
           case when (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' then a->>'session_id' end as sess,
           case when (a->>'engine') ~ '^[a-z][a-z0-9_-]{0,19}$' then a->>'engine' end as engine,
           left(nullif(btrim(coalesce(a->>'model', '')), ''), 60) as model,
           case when (a->>'partner_id') ~ '^p_[0-9a-f]{20}$' then a->>'partner_id' end as sent
    from jsonb_array_elements(p_windows) with ordinality as t(a, ord)
    -- 指名這台既有夥伴的先處理，再來是其他帶編號的，最後是沒帶編號的
    order by exists (select 1 from relay.partners p where p.node = p_node and p.partner_id = a->>'partner_id') desc,
             coalesce((a->>'partner_id') ~ '^p_[0-9a-f]{20}$', false) desc,
             ord
  loop
    if w.name = any(v_dup_names) or (w.sess is not null and w.sess = any(v_dup_sess))
       or (w.sent is not null and w.sent = any(v_dup_ids)) then
      continue;
    end if;
    v_pid := null;
    v_new := false;
    v_replaced := null;
    v_p := null;

    if w.sent is not null then
      select * into v_p from relay.partners where partner_id = w.sent for update;
      if v_p.partner_id is null then
        -- 指定接班併掉的編號：改用接班後那一位（還在這台的話）
        select p.partner_id into v_pid
          from relay.partner_handovers h join relay.partners p on p.partner_id = h.partner_id
          where h.replaced_id = w.sent and h.to_node = p_node and p.node = p_node
          order by h.at desc, p.partner_id limit 1;
        if v_pid is null then
          v_pid := w.sent;
          v_new := true;
        else
          v_replaced := w.sent;
          select * into v_p from relay.partners where partner_id = v_pid for update;
        end if;
      elsif v_p.node <> p_node then
        v_refused := v_refused || to_jsonb(w.sent);
        continue;
      else
        v_pid := w.sent;
      end if;
    elsif v_legacy then
      -- 舊版電腦（整批沒有任何一列帶編號）：與上一版相同。先看對話（同對話＝同一位，名字變了就是改名），
      -- 再看名字（名字相同＝同一位，對話換了就記一次交接），都認不到才建新夥伴；沒有對話編號的視窗也一樣處理
      if w.sess is not null then
        select p.partner_id into v_pid
          from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
          where s.session_id = w.sess and p.node = p_node
          order by s.ended_at desc nulls first, p.updated_at desc, p.partner_id limit 1;
      end if;
      if v_pid is not null then
        select * into v_p from relay.partners where partner_id = v_pid for update;
      else
        select * into v_p from relay.partners where node = p_node and current_name = w.name for update;
        v_pid := v_p.partner_id;
        if v_pid is null then
          v_new := true;
          v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
        end if;
      end if;
    else
      if w.sess is null then
        continue;
      end if;
      select p.partner_id into v_pid
        from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
        where s.session_id = w.sess and p.node = p_node and p.partner_id <> all (v_sent || v_used)
        -- 同節點有多位記著這段對話時：還沒結束的優先，其次結束時間最近的（最後持有的那位），再來才看更新時間
        order by s.ended_at desc nulls first, p.updated_at desc, p.partner_id limit 1;
      if v_pid is null then
        v_new := true;
        v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
      else
        select * into v_p from relay.partners where partner_id = v_pid for update;
      end if;
    end if;
    -- 併掉的編號指到的那一位，這一批已經有別列處理過（舊版電腦的名單沒有併掉的編號，照上一版不檢查）
    if not v_legacy and v_pid = any(v_used) then
      continue;
    end if;

    -- 這一位要拿這個名字（改名或新建）：名字若還掛在另一位夥伴身上，讓出來並記成對方的舊名
    if v_new or v_p.current_name is distinct from w.name then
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
    end if;

    if v_new then
      insert into relay.partners (partner_id, tenant_id, node, current_name, current_session, engine, model)
        values (v_pid, v_tenant, p_node, w.name, w.sess, w.engine, w.model);
      if w.sess is not null then
        insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess);
      end if;
      v_p := null;
    elsif v_p.current_name is distinct from w.name then
      if v_p.current_name is not null then
        update relay.partner_names set renamed_at = now() where partner_id = v_pid and name = v_p.current_name
          and renamed_at = (select max(m.renamed_at) from relay.partner_names m where m.partner_id = v_pid and m.name = v_p.current_name);
        if not found then
          insert into relay.partner_names (partner_id, name) values (v_pid, v_p.current_name);
        end if;
      end if;
      update relay.partners set current_name = w.name, updated_at = now() where partner_id = v_pid;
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

    -- 電腦指名了這一位：這段對話只留在他身上。同節點其他夥伴還沒結束的這段紀錄標成結束（不刪列），
    -- 他們的目前對話若是這段也清掉（喚醒用的是這一欄），不碰 updated_at；自己那段若已結束就重開
    if w.sent is not null and w.sess is not null then
      update relay.partner_sessions s set ended_at = now() from relay.partners p
        where s.partner_id = p.partner_id and p.node = p_node and s.session_id = w.sess and s.ended_at is null and p.partner_id <> v_pid;
      update relay.partners set current_session = null
        where node = p_node and current_session = w.sess and partner_id <> v_pid;
      update relay.partner_sessions set ended_at = null where partner_id = v_pid and session_id = w.sess and ended_at is not null;
    end if;

    -- 引擎與模型有帶且不同才更新；其餘只在超過 1 分鐘沒動時碰一下 updated_at（重複回報不產生寫入）
    update relay.partners set engine = coalesce(w.engine, engine), model = coalesce(w.model, model), updated_at = now()
      where partner_id = v_pid
        and (engine is distinct from coalesce(w.engine, engine) or model is distinct from coalesce(w.model, model)
             or updated_at < now() - interval '1 minute');

    v_used := v_used || v_pid;
    v_out := v_out || jsonb_build_array(jsonb_build_object('name', w.name, 'partner_id', v_pid)
      || case when v_replaced is null then '{}'::jsonb else jsonb_build_object('replaced', v_replaced) end);
  end loop;
  v_result := jsonb_build_object('partners', v_out);
  if jsonb_array_length(v_dropped) > 0 then
    v_result := v_result || jsonb_build_object('dropped', v_dropped);
  end if;
  if jsonb_array_length(v_refused) > 0 then
    v_result := v_result || jsonb_build_object('refused', v_refused);
  end if;
  return v_result;
end;
$function$;

-- asn_relay_partner_succeed(uuid,text,text,text,text)（原定義：20261123120000_online_window.sql）
CREATE OR REPLACE FUNCTION public.asn_relay_partner_succeed(p_user uuid, p_caller text, p_predecessor text, p_node text, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_p relay.partners%rowtype;
  v_n relay.partners%rowtype;
  v_tenant uuid;
  v_a text;
  v_b text;
begin
  if p_user is null or p_predecessor is null or p_predecessor !~ '^p_[0-9a-f]{20}$'
     or p_node is null or p_name is null or char_length(p_name) not between 1 and 60 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 本人簽章：簽章的人要擁有「呼叫的節點」與「新視窗所在的節點」
  if not public.asn_user_owns_node(p_user, p_caller) or not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;

  select * into v_p from relay.partners where partner_id = p_predecessor;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_p.tenant_id is distinct from v_tenant then
    return jsonb_build_object('error', 'forbidden');
  end if;

  -- 兩個節點的同步鎖按固定順序拿（避免互等），接班期間不讓名單同步插進來
  v_a := least(p_node, v_p.node);
  v_b := greatest(p_node, v_p.node);
  perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_a));
  if v_b <> v_a then
    perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_b));
  end if;

  select * into v_p from relay.partners where partner_id = p_predecessor for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_n from relay.partners where node = p_node and current_name = p_name for update;
  if not found then
    -- 新視窗還沒被 partner_sync 認進來（橋剛啟動）：請稍後再試
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_n.partner_id = v_p.partner_id then
    return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);   -- 已經是同一位（重複送出）
  end if;
  -- 前任的視窗還開著（3 分鐘內名單有它）→ 不接班，免得兩個視窗搶同一個夥伴 ID
  if v_p.current_name is not null and exists (
       select 1 from relay.roster r where r.node = v_p.node and r.name = v_p.current_name and r.seen_at > now() - relay.online_window()) then
    return jsonb_build_object('error', 'predecessor_live');
  end if;

  -- session：前任現在開著的收尾，新夥伴的 session 全部併過來（同一個 session 兩邊都有就留前任的）
  update relay.partner_sessions set ended_at = now() where partner_id = v_p.partner_id and ended_at is null;
  delete from relay.partner_sessions s where s.partner_id = v_n.partner_id
    and s.session_id in (select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id);
  update relay.partner_sessions set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
  delete from relay.partner_sessions s
    where s.partner_id = v_p.partner_id and s.ended_at is not null and s.session_id not in (
      select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id
      order by s2.started_at desc, s2.session_id limit 50);
  -- 舊名字紀錄、信上的夥伴欄位都改指前任
  insert into relay.partner_names (partner_id, name, renamed_at)
    select v_p.partner_id, n.name, n.renamed_at from relay.partner_names n where n.partner_id = v_n.partner_id
    on conflict do nothing;
  update relay.messages set to_partner_id = v_p.partner_id where to_partner_id = v_n.partner_id;
  update relay.messages set from_partner_id = v_p.partner_id where from_partner_id = v_n.partner_id;
  -- 之前併進新視窗那筆的編號改指前任（刪掉那筆會連紀錄一起消失，電腦端就找不到該換成誰）
  update relay.partner_handovers set partner_id = v_p.partner_id where partner_id = v_n.partner_id and replaced_id is not null;
  -- 新視窗原本那筆夥伴刪掉（名字與 session 歷史已搬走），名字讓給前任
  delete from relay.partners where partner_id = v_n.partner_id;

  -- 前任原本的名字記成舊名（同節點才有意義：寄給它的信會轉到新名字）
  if v_p.current_name is not null and v_p.node = p_node and v_p.current_name <> p_name then
    insert into relay.partner_names (partner_id, name) values (v_p.partner_id, v_p.current_name);
  end if;
  update relay.partners
    set node = p_node, tenant_id = v_n.tenant_id, current_name = p_name, current_session = v_n.current_session,
        engine = coalesce(v_n.engine, engine), model = coalesce(v_n.model, model), updated_at = now()
    where partner_id = v_p.partner_id;
  -- replaced_id：併掉的那個編號。電腦端下次同步還帶著它時，照這一筆換成前任
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user, v_n.partner_id);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;

commit;
