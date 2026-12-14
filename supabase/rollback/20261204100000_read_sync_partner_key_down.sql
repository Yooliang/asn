-- 回復 20261204100000_read_sync_partner_key.sql（#2479 B5）：asn_relay_read_sync 換回上一版（20261129600000_read_sync_drop_bad_mark.sql）原文。
-- 回復後 p_ 開頭但格式不對的鍵又會被收下。資料不動（套用期間沒有轉換、沒有刪除任何列）。
begin;

-- asn_relay_read_sync(text,uuid,jsonb)（原定義：20261129600000_read_sync_drop_bad_mark.sql）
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
