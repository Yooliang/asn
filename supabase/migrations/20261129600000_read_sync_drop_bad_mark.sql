-- #2511：已讀同步（read_sync）的 p_marks 裡有一筆格式壞（鍵太短／太長／含控制字元、位置不是正數或超出範圍、不是物件），
-- 不再整批回 bad_request，改成「只丟那一筆、其餘照收、照回成功」，做法與 #2510（帳號回報）、#2505（夥伴編號同步）相同。
-- 只重新定義 public.asn_relay_read_sync（上一版：20261023080000_read_sync.sql）。沒有改資料表、沒有新增函式。
-- 驗的規則一個字都沒放寬（一筆一筆照舊判斷）：
--   要是物件；key 要是字串、3～140 字；at 要是數字、大於 0、不超過 4102444800000。
--   新增一條「與 Edge 一致」的規則：key 含控制字元（U+0001～U+001F、U+007F）算壞（Edge 一直有擋，資料庫以前沒擋，字串型別本來就放不進 U+0000）。
--   名單層級照舊整份 bad_request：p_marks 不是陣列、超過 100 筆。授權（簽章、擁有節點）也照舊整份 forbidden。
-- 原因代碼：not_object（不是物件）、bad_key（鍵缺少、不是字串、長度不對、含控制字元）、bad_at（位置缺少、不是數字、不在範圍內）。
-- 每個帳號最多 2000 個對話鍵的上限只看「收下的」那幾筆：壞的那幾筆不算新增，也不會害好的被擋。
-- 回應：照原本成功格式不變；有丟東西時才多兩個頂層鍵（沒丟任何一筆就完全不帶，成功回應與改之前逐字相同）：
--   dropped          整數＝被丟掉的筆數。
--   dropped_reasons  字串陣列＝原因代碼，依原順序、每丟一筆一個（最多 100 個，與筆數上限相同）；不含鍵的原文。
--   舊版用戶端與舊 Edge 只讀 ok／marks，多的鍵被忽略。
-- 全部都壞（名單非空、收下的是空的）：不寫任何東西，回成功＋目前已存的 marks＋dropped；空陣列 [] 照舊視為「只取回」。
-- 授權、SECURITY DEFINER、search_path、revoke／grant 都不動。
-- 部署順序：migration → Edge（Edge 自己也先丟壞的那一筆，兩邊規則相同；提早上任何一步都不會壞）。電腦端的 Rust 也先丟壞的那一筆，不依賴後台。
-- 回復：supabase/sql/rollback/20261129600000_read_sync_drop_bad_mark_down.sql（函式換回上一版原文，壞一筆又整批退回）。
begin;

create or replace function public.asn_relay_read_sync(p_actor text, p_signed_user uuid, p_marks jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_ms numeric;
  v_good jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_reason text;
begin
  if p_signed_user is null or p_actor is null
     or not exists (select 1 from relay.nodes where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_marks is null or jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- #2511：一筆一筆檢查，壞的那一筆只丟那一筆（記下原因代碼），好的留下來照寫
  -- 欄位缺少時 jsonb_typeof 會是 null（比較結果不成立），所以一律用 coalesce 與 case 逐層判斷，缺欄位也算壞格式
  for m in select * from jsonb_array_elements(p_marks) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'key'), '') <> 'string' then 'bad_key'
      when char_length(m->>'key') not between 3 and 140 then 'bad_key'
      when (m->>'key') ~ '[\u0001-\u001f\u007f]' then 'bad_key'
      when coalesce(jsonb_typeof(m->'at'), '') <> 'number' then 'bad_at'
      when (m->>'at')::numeric <= 0 or (m->>'at')::numeric > 4102444800000 then 'bad_at'
      else null
    end;
    if v_reason is null then
      v_good := v_good || jsonb_build_array(m);
    else
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  -- 每個帳號最多 2000 個對話鍵（只擋新增，已有的照常更新；只看收下的那幾筆）
  if (select count(*) from relay.read_marks where user_id = p_signed_user) >= 2000
     and exists (select 1 from jsonb_array_elements(v_good) e
                 where not exists (select 1 from relay.read_marks r where r.user_id = p_signed_user and r.key = e->>'key')) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  for m in select * from jsonb_array_elements(v_good) loop
    v_ms := (m->>'at')::numeric;
    insert into relay.read_marks (user_id, key, read_at)
      values (p_signed_user, m->>'key', least(to_timestamp(v_ms / 1000.0), now() + interval '5 minutes'))
      on conflict (user_id, key) do update
        set read_at = greatest(relay.read_marks.read_at, excluded.read_at),
            updated_at = case when excluded.read_at > relay.read_marks.read_at then now() else relay.read_marks.updated_at end;
  end loop;
  -- 信件只留 90 天，超過的已讀位置也沒有用
  delete from relay.read_marks where user_id = p_signed_user and updated_at < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'marks', coalesce((
    select jsonb_object_agg(key, floor(extract(epoch from read_at) * 1000)::bigint) from relay.read_marks where user_id = p_signed_user
  ), '{}'::jsonb))
  || case when jsonb_array_length(v_reasons) > 0
       then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
       else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_read_sync(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_read_sync(text, uuid, jsonb) to service_role;

commit;
