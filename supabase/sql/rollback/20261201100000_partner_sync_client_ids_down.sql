-- 回復 20261201100000_partner_sync_client_ids.sql（#2479）：兩支函式換回套用前的原文。
-- 要退到更早的版本時，本檔最先跑。relay 函式要一起退回上一版（新版會轉 refused、不轉 seq）。
-- 資料不動：本張生效期間用電腦發的編號建的夥伴、讓出的名字、對話紀錄，回復後維持原狀。
-- relay.partner_handovers 的 replaced_id 欄與索引保留（不刪資料）：回復後的函式不讀不寫。
begin;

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
  w record;
  v_pid text;
  v_p relay.partners%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_released text[] := array[]::text[];
  v_claimed text[] := array[]::text[];
  v_result jsonb;
  v_strict boolean;
  v_new boolean;
  v_dup_keys text[];
  v_used text[] := array[]::text[];
  v_again boolean;
  v_keep boolean;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_windows is null or jsonb_typeof(p_windows) <> 'array' or jsonb_array_length(p_windows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- #2479 B7：有任何一筆帶 seq 鍵＝新做法（看過濾之前的整份名單）
  v_strict := exists (select 1 from jsonb_array_elements(p_windows) a where jsonb_typeof(a) = 'object' and a ? 'seq');
  -- #2505：名字不合規則的那一筆只丟那一筆（規則與改之前相同），其餘照收；之後的處理都只看收下來的 p_windows
  -- #2479 B7：新做法的 seq、new_partner、new_key 格式不對也只丟那一筆，但不讓出名字
  select coalesce(jsonb_agg(c.v order by c.ord) filter (where c.reason is null), '[]'::jsonb),
         coalesce(jsonb_agg(case when jsonb_typeof(c.v->'name') = 'string' then left(c.v->>'name', 80) else '' end order by c.ord) filter (where c.reason is not null and c.reason <> 'released'), '[]'::jsonb),
         coalesce(array_agg(distinct c.v->>'session_id') filter (where c.reason is not null and c.reason not in ('bad_seq', 'bad_new_partner', 'bad_declare', 'bad_new_key')
                    and jsonb_typeof(c.v) = 'object'
                    and jsonb_typeof(c.v->'session_id') = 'string' and (c.v->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$'), array[]::text[])
    into p_windows, v_dropped, v_released
    from (select a.v, a.ord,
                 case when jsonb_typeof(a.v) = 'object' and a.v->>'released' = 'true' then 'released'
                      when jsonb_typeof(a.v) <> 'object' then 'not_object'
                      when jsonb_typeof(a.v->'name') is distinct from 'string' then 'bad_name'
                      when char_length(a.v->>'name') not between 1 and 60 then 'bad_length'
                      when (a.v->>'name') ~ '[[:cntrl:]]' then 'control_char'
                      when v_strict and (jsonb_typeof(a.v->'seq') is distinct from 'number' or (a.v->>'seq') !~ '^([0-9]|[1-9][0-9])$') then 'bad_seq'
                      when v_strict and a.v ? 'new_partner' and jsonb_typeof(a.v->'new_partner') <> 'boolean' then 'bad_new_partner'
                      when v_strict and a.v->>'new_partner' = 'true' and (a.v->>'partner_id') ~ '^p_[0-9a-f]{20}$' then 'bad_declare'
                      when v_strict and a.v ? 'new_key' and (jsonb_typeof(a.v->'new_key') is distinct from 'string' or (a.v->>'new_key') !~ '^t_[0-9a-f]{20}$') then 'bad_new_key'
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

  -- #2479 B7：宣告與對話都認不到、得靠去重鑰匙的列裡，同一把鑰匙出現兩次以上的
  select coalesce(array_agg(d.k), array[]::text[]) into v_dup_keys from (
    select a->>'new_key' as k from jsonb_array_elements(p_windows) a
    where v_strict and a->>'new_key' is not null and not coalesce((a->>'partner_id') = any(v_claimed), false)
      and not exists (select 1 from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
        where s.session_id = a->>'session_id' and p.node = p_node and p.partner_id <> all (v_claimed))
    group by 1 having count(*) > 1) d;

  for w in
    select a->>'name' as name,
           case when (a->>'session_id') ~ '^[A-Za-z0-9_-]{8,80}$' then a->>'session_id' end as sess,
           case when (a->>'engine') ~ '^[a-z][a-z0-9_-]{0,19}$' then a->>'engine' end as engine,
           left(nullif(btrim(coalesce(a->>'model', '')), ''), 60) as model,
           case when (a->>'partner_id') = any(v_claimed) then a->>'partner_id' end as claim,
           a->'seq' as seq,
           case when v_strict then a->>'new_key' end as new_key
    from jsonb_array_elements(p_windows) with ordinality as t(a, ord)
    -- 有認得宣告的先處理（它們的名字先定下來，沒宣告的才不會依名字接走）。
    -- #2479 B7 新做法接著處理對話在這台有紀錄的，再來是去重鑰匙已發過的（它們的改名先記下，新編號才拿名字；
    -- 對話在鑰匙之前，鑰匙才看得到哪一位已被認走）。沒有任何宣告、也不是新做法時就是原本的順序
    order by coalesce((a->>'partner_id') = any(v_claimed), false) desc,
             (v_strict and exists (select 1 from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
                where s.session_id = a->>'session_id' and p.node = p_node and p.partner_id <> all (v_claimed))) desc,
             (v_strict and exists (select 1 from relay.partners p
                where p.node = p_node and p.new_key = a->>'new_key' and p.partner_id <> all (v_claimed))) desc,
             ord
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
    -- #2479 B7：宣告與對話都認不到：這台已經用同一把去重鑰匙發過就是那一位（本批已被認走的不算）
    v_again := false;
    if v_pid is null and w.new_key is not null then
      -- 同一批好幾列都得靠同一把鑰匙：分不出是哪一列，整組不處理
      if w.new_key = any(v_dup_keys) then
        continue;
      end if;
      select p.partner_id into v_pid from relay.partners p
        where p.node = p_node and p.new_key = w.new_key and p.partner_id <> all (v_claimed || v_used);
      v_again := v_pid is not null;
    end if;
    v_new := false;
    if v_pid is not null then
      select * into v_p from relay.partners where partner_id = v_pid for update;
    else
      v_p := null;
      -- 規則 2（只有不帶 seq 的呼叫用）：名字相同 → 同一位夥伴；session 換了就記一次交接
      if not v_strict then
        select * into v_p from relay.partners where node = p_node and current_name = w.name for update;
        v_pid := v_p.partner_id;
      end if;
      -- 規則 3：都認不到 → 新夥伴
      if v_pid is null then
        v_new := true;
        v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
      end if;
    end if;

    -- 這一位要拿這個名字（改名；新做法發新編號也是）：名字若還掛在另一位夥伴身上，讓出來並記成對方的舊名
    -- （不帶 seq 的新夥伴一定是沒有人掛著這個名字，不用讓）
    -- #2479 B7：靠去重鑰匙認回的那一位，名字掛在別位身上就不改名、不讓任何人讓出
    v_keep := false;
    if v_again then
      v_keep := coalesce(relay.partner_resolve(p_node, w.name, true), v_pid) <> v_pid;
    end if;
    if not v_keep and ((v_new and v_strict) or (not v_new and v_p.current_name is distinct from w.name)) then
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
      -- 鑰匙已經掛在別位身上（本批被認走的那一位）就不存
      insert into relay.partners (partner_id, tenant_id, node, current_name, current_session, engine, model, new_key)
        values (v_pid, v_tenant, p_node, w.name, w.sess, w.engine, w.model,
                case when not exists (select 1 from relay.partners p where p.node = p_node and p.new_key = w.new_key) then w.new_key end);
      if w.sess is not null then
        insert into relay.partner_sessions (partner_id, session_id) values (v_pid, w.sess);
      end if;
      v_p := null;
    elsif not v_keep and v_p.current_name is distinct from w.name then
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

    -- #2479 B2：這一批有認得的宣告時，一段對話只留在這一位身上（宣告可以讓視窗落到原本沒記著這段對話的夥伴）。
    -- 同節點其他夥伴還沒結束的這段紀錄標成結束（不刪列；規則 1 的排序讓還沒結束的那位優先）。
    -- 他們的目前對話若是這段也清掉（喚醒用的是這一欄）。不碰 updated_at。沒有任何認得的宣告時不做
    if w.sess is not null and cardinality(v_claimed) > 0 then
      update relay.partner_sessions s set ended_at = now() from relay.partners p
        where s.partner_id = p.partner_id and p.node = p_node and s.session_id = w.sess and s.ended_at is null and p.partner_id <> v_pid;
      update relay.partners set current_session = null
        where node = p_node and current_session = w.sess and partner_id <> v_pid;
      -- #2479 B7：宣告者自己那段若是已結束，重開
      if v_strict and w.claim is not null then
        update relay.partner_sessions set ended_at = null where partner_id = v_pid and session_id = w.sess and ended_at is not null;
      end if;
    end if;

    -- 引擎與模型有帶且不同才更新；其餘只在超過 1 分鐘沒動時碰一下 updated_at（重複回報不產生寫入）
    update relay.partners set engine = coalesce(w.engine, engine), model = coalesce(w.model, model), updated_at = now()
      where partner_id = v_pid
        and (engine is distinct from coalesce(w.engine, engine) or model is distinct from coalesce(w.model, model)
             or updated_at < now() - interval '1 minute');

    v_used := v_used || v_pid;
    v_out := v_out || jsonb_build_array(jsonb_build_object('name', w.name, 'partner_id', v_pid)
      || case when w.seq is null then '{}'::jsonb else jsonb_build_object('seq', w.seq) end);
  end loop;
  v_result := jsonb_build_object('partners', v_out);
  if jsonb_array_length(v_dropped) > 0 then
    v_result := v_result || jsonb_build_object('dropped', v_dropped);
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
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;

commit;
