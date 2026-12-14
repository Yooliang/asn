-- #2731 用量列「重新起算」：擁有者按一下，用量列另外顯示「從這一刻起新增了多少」。
-- 背景：用量列只有「全部」（目前視窗加之前各視窗的合計），用久了數字很大，看不出最近到底用了多少。
-- 做法：記一個起算點（按下去的時間、按下去那一刻的「全部」），名單函式回報起算後的量。
--  1. relay.partners 只加三個可空欄位（以夥伴為單位，換視窗不重算；不改主鍵、不刪欄、套用時不轉換、不改寫任何既有資料）：
--     usage_since_at（擁有者最後一次按「重新起算」的時間）、usage_since_base（按下去那一刻的「全部」）、
--     usage_pruned（按下去之後，被修剪掉的舊對話原本佔「全部」的量；空值當 0）。從沒按過三個都是空。
--  2. 新函式 asn_relay_partner_usage_since(p_actor, p_signed_user, p_node, p_partner_id)：照封存（asn_relay_partner_archive）的做法——
--     簽章者必須擁有呼叫節點與目標夥伴所在節點、同租戶。夥伴要有用量（名單上有 usage）才能起算；沒有用量回 no_usage、不存起算點。
--     成功＝起算點取代舊的（再按一次重新開始）：since_at＝現在、base＝現在的「全部」、usage_pruned 歸 0，回 { ok: true, since_at, since_total: 0 }。
--     失敗一律回 { ok: false, error }：bad_request／forbidden／not_found／no_usage。
--  3. relay.partner_usage_json(partner_id)：原有八個欄位逐字照舊（total＝名單上的「全部」，不變）；多三個（一律出現，沒有值就是 null，不是缺欄位）：
--     first_at（該夥伴有用量的對話裡最早的開始時間）、since_at（起算時間）、
--     since_total（起算後的量＝greatest(0, 全部 ＋ usage_pruned − 起算點)，永遠不小於 0；從沒按過就是 null）。
--     asn_relay_list 本來就用這支函式組 usage，所以三個欄位自然帶出（在線與離線兩種列都有）；asn_relay_list 本張不動。
--  4. 修剪補回：夥伴換對話時 relay 會刪掉最舊的已結束對話（每位夥伴只留 50 筆；夥伴交接併對話時也會修剪），被刪掉的用量就不再算進「全部」。
--     不補的話，起算後已累加的量 d 只要不小於被刪的量 P，「全部」沒掉到起算點以下，起算後的量就永久少 P。
--     所以在 relay.partner_sessions 加 BEFORE DELETE 的逐列觸發器（函式 relay.partner_session_add_usage_pruned，security definer、不開放給任何角色）：
--     被刪那列有用量（usage_at 不為空）、而且這位夥伴有起算點（usage_since_at 不為空）時，把它對「全部」的貢獻（新送出加輸出）累加到
--     relay.partners.usage_pruned（用主鍵找那一列）；沒有起算點的夥伴一個 UPDATE 都不做。觸發器不攔任何刪除，也不重寫任何同步函式。
--  5. asn_relay_partner_usage_put(p_node, p_rows)：各電腦每輪都打的路徑，改動最小——其餘逐字照上一版（20261205100000），
--     只在「某一列真的寫進去」之後多一道：這位夥伴有起算點、而且新的「全部」加 usage_pruned（用 relay.partner_usage_json 的 total，與名單同一個算法）
--     比起算點小（同一段對話的用量被往下校準，這是修剪補回之外真正往下掉的情形），才把起算點降到「全部」加 usage_pruned（只降不升）；沒掉就一個 UPDATE 都不做。
--     不降的話，之後新增的用量要先把差額補回來才開始算，等於被吞掉一段；降的時候只改 relay.partners 那一列（用主鍵找）。
-- 已知限制：被修剪掉的對話由 usage_pruned 補回，起算後的量不會因修剪少算（名單上的「全部」仍會因修剪變小，與以前一樣）。
--   只有「同一段對話的用量被往下校準」這種真的往下掉，起算後的量才會一起縮：偵測到掉下去的那一次寫入把起算點降到新的「全部」加 usage_pruned，
--   那一次寫入所帶的增量併進新的起算點、不計入；之後新增的用量照算。
-- 部署順序：先本 migration、再 Edge relay、最後電腦版。舊版電腦／手機不認識新欄位，照舊略過 usage 多出來的欄位，不會壞。
-- 回復：supabase/rollback/20261205163000_usage_since_reset_down.sql（兩支函式換回上一版、新函式刪掉、觸發器與觸發器函式刪掉、新增的三個欄位刪掉；只回復這一版）
-- 回復只能走回復檔（supabase/rollback/20261205163000_usage_since_reset_down.sql）：usage_pruned 欄位不能單獨 drop——
--   觸發器還在時欄位被刪，之後每次換視窗刪到有用量的對話都會失敗（觸發器要累加的欄位不見了），夥伴同步整輪回滾。
--   一定要照回復檔的順序：先刪觸發器、再刪觸發器函式、最後才刪欄位。
begin;

alter table relay.partners
  add column if not exists usage_since_at timestamptz,
  add column if not exists usage_since_base bigint,
  add column if not exists usage_pruned bigint;

-- #2731 修剪補回：relay.partner_sessions 的對話被刪掉時，把它對「全部」的貢獻記到夥伴的 usage_pruned（只在有起算點時）。
-- 只有「有用量（usage_at 不為空）」的對話才算進「全部」（見 relay.partner_usage_json），所以只有這種列才補；沒有起算點的夥伴 where 不符合、不會有 UPDATE。
-- 不吞錯：累加與刪除在同一個交易，累加失敗就整筆刪除一起失敗、下一輪同步重試，不會默默少算。
create or replace function relay.partner_session_add_usage_pruned()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if old.usage_at is not null then
    update relay.partners
       set usage_pruned = coalesce(usage_pruned, 0) + coalesce(old.usage_new, 0) + coalesce(old.usage_out, 0)
     where partner_id = old.partner_id and usage_since_at is not null;
  end if;
  return old;
end;
$function$;
revoke all on function relay.partner_session_add_usage_pruned() from public, anon, authenticated;

drop trigger if exists partner_sessions_add_usage_pruned on relay.partner_sessions;
create trigger partner_sessions_add_usage_pruned before delete on relay.partner_sessions
  for each row execute function relay.partner_session_add_usage_pruned();

-- asn_relay_partner_usage_put(text,jsonb)（原定義：20261205100000_usage_on_partner_sessions.sql）；寫入一列後多一道「起算點只降不升」（比的是全部加 usage_pruned）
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
        -- #2731 起算點只降不升：這位夥伴有起算點、而且新的「全部」加 usage_pruned 比起算點小（同一段對話的用量被往下校準）才降到「全部」加 usage_pruned；
        -- 被修剪的舊對話已由 usage_pruned 補回，不會掉到這裡。沒掉（或沒有起算點、或這段對話還沒有用量）一個 UPDATE 都不做。
        -- 「全部」用 relay.partner_usage_json 的 total，與名單同一個算法；用主鍵找那一列
        update relay.partners q
           set usage_since_base = t.total + coalesce(q.usage_pruned, 0)
          from (select x.partner_id, (relay.partner_usage_json(x.partner_id) ->> 'total')::bigint as total
                  from relay.partner_sessions s2
                  join relay.partners x on x.partner_id = s2.partner_id
                 where s2.session_id = m->>'session_id' and x.node = p_node and x.usage_since_base is not null) t
         where q.partner_id = t.partner_id and t.total + coalesce(q.usage_pruned, 0) < q.usage_since_base;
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

-- relay.partner_usage_json(text)（原定義：20261205100000_usage_on_partner_sessions.sql）；原有八個欄位逐字照舊（total 不變），多 first_at、since_at、since_total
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
           'total', c.usage_new + c.usage_out + b.v,
           'first_at', f.v,
           'since_at', p.usage_since_at,
           'since_total', case when p.usage_since_at is null then null
                               else greatest(0, c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0) - coalesce(p.usage_since_base, 0)) end)
    from relay.partner_sessions c
    join relay.partners p on p.partner_id = c.partner_id and p.current_session = c.session_id
    left join relay.nodes nd on nd.id = c.usage_node
    cross join lateral (select coalesce(sum(coalesce(o.usage_new, 0) + coalesce(o.usage_out, 0)), 0)::bigint as v
                          from relay.partner_sessions o
                         where o.partner_id = c.partner_id and o.session_id <> c.session_id and o.usage_at is not null) b
    cross join lateral (select min(x.started_at) as v from relay.partner_sessions x
                         where x.partner_id = c.partner_id and x.usage_at is not null) f
   where c.partner_id = p_partner and c.usage_at is not null;
$function$;
revoke all on function relay.partner_usage_json(text) from public, anon, authenticated;

-- 新函式：擁有者按「重新起算」。照 asn_relay_partner_archive 的簽章者與節點擁有權檢查；起算點存在夥伴（relay.partners）上
create or replace function public.asn_relay_partner_usage_since(p_actor text, p_signed_user uuid, p_node text, p_partner_id text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_total bigint;
  v_at timestamptz := now();
begin
  if p_node is null or p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t
                   and public.asn_user_owns_node(p_signed_user, p_node)) then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  -- 夥伴要在目標節點上、同租戶。順便把這一列鎖住（for update）：下面算「全部」的查詢要等拿到鎖之後才開始，
  -- 換視窗修剪（刪對話的觸發器會改這一列的 usage_pruned）若正好在中間提交，不會被後面的 usage_pruned = 0 洗掉；
  -- 反過來修剪那邊要等這個交易做完才改。只鎖這一列、不拿對話的鎖，鎖的順序單純，不會與同步函式或用量寫入互相卡死
  perform 1 from relay.partners p
    where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  -- 「全部」與名單同一個算法；名單上沒有 usage 的夥伴（沒有用量資料）不能起算，也不存 0 的起算點
  v_total := (relay.partner_usage_json(p_partner_id) ->> 'total')::bigint;
  if v_total is null then
    return jsonb_build_object('ok', false, 'error', 'no_usage');
  end if;
  -- 起算點取代舊的：被修剪的量一併歸 0（它只對「這個起算點之後」才有意義）
  update relay.partners set usage_since_at = v_at, usage_since_base = v_total, usage_pruned = 0 where partner_id = p_partner_id;
  return jsonb_build_object('ok', true, 'since_at', v_at, 'since_total', 0);
end;
$function$;
revoke all on function public.asn_relay_partner_usage_since(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_usage_since(text, uuid, text, text) to service_role;

commit;
