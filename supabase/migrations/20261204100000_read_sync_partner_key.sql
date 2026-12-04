-- #2479 B5 已讀同步（read_sync）：p_ 開頭的鍵必須就是夥伴編號（p_ 加 20 個小寫十六進位字元），其餘 p_ 開頭的字串當壞鍵丟掉。
-- 背景：已讀鍵、帳號釘選的 id、封存的鍵本來就是任意字串，夥伴編號當鍵（p_…）早就收得進去；畫面改成只用編號當鍵之後，
-- 「p_ 開頭」就是編號的專用寫法，格式不對的 p_ 字串不可能對上任何夥伴，留著只是垃圾列。
-- 只重新定義 public.asn_relay_read_sync（上一版：20261129600000_read_sync_drop_bad_mark.sql），多一條判斷：
--   key 以 p_ 開頭但不符合 ^p_[0-9a-f]{20}$ → 原因代碼 bad_key（和其他壞鍵一樣只丟那一筆、其餘照收）。
-- 不變：n:節點/名字（舊的名字鍵）、n:節點/（節點層級）、g:群組代號都照舊收；已存的舊列不轉不刪；長度、控制字元、at 範圍、
--   100 筆與 2000 鍵上限、授權、回應格式、SECURITY DEFINER、search_path、revoke／grant 都和上一版相同。
-- 帳號釘選（asn_account_chat_pins）與封存（asn_relay_partner_archive）不用改：釘選 id 是 1～200 字的任意字串、
--   封存的夥伴編號有 ^p_[0-9a-f]{20}$ 檢查、名字鍵（n:節點/名字）仍可用；測試見 supabase/test/read_sync_partner_key_sql.test.mjs。
-- 舊版電腦：只會送合格的夥伴編號或 n:／g: 鍵，行為不變。
-- 部署順序：migration → Edge（Edge 先丟同一種壞鍵，兩邊規則相同；提早上任何一步都不會壞）。
-- 回復：supabase/rollback/20261204100000_read_sync_partner_key_down.sql（函式換回上一版原文）。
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
      -- #2479 B5：p_ 開頭就是夥伴編號的專用寫法，格式不對的丟掉（名字鍵是 n: 開頭，不受影響）
      when (m->>'key') ~ '^p_' and (m->>'key') !~ '^p_[0-9a-f]{20}$' then 'bad_key'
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
