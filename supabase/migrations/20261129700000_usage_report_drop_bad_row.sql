-- #2512：無頭節點每小時用量回報（usage_report）的 p_rows 裡有一列格式壞（不是物件、時段不對、任一個計數欄位不對），
-- 不再整批回 bad_request，改成「只丟那一列、其餘照收、照回成功」，做法與 #2511（已讀同步）、#2510（帳號回報）相同。
-- 只重新定義 public.asn_relay_usage_report（上一版：20261024100000_node_usage_hourly.sql）。沒有改資料表、沒有新增函式。
-- 驗的規則一個字都沒放寬、沒收緊（一列一列照舊判斷）：
--   要是物件；hour 要是字串、能轉成時間、剛好整點、不早於 2020-01-01、不晚於現在一小時以上；
--   七個計數欄位（input_tokens、cache_read_tokens、cache_creation_tokens、output_tokens、tasks_ok、tasks_failed、rounds）
--   都要是數字、且寫成 1～15 位的非負整數。
--   名單層級照舊整份 bad_request：p_rows 不是陣列、空陣列、超過 48 筆。授權（節點存在且啟用）也照舊整份 forbidden。
-- 原因代碼（一列只記一個，依下面的順序先中者為準）：not_object（不是物件）、bad_hour（hour 缺少、不是字串、轉不成時間、不是整點、超出範圍）、
--   bad_count（七個計數欄位任一個缺少、不是數字、不是 1～15 位非負整數）。
-- 回應：照原本成功格式不變；有丟東西時才多兩個頂層鍵（沒丟任何一列就完全不帶，成功回應與改之前逐字相同）：
--   dropped          整數＝被丟掉的筆數。
--   dropped_reasons  字串陣列＝原因代碼，依原順序、每丟一列一個（最多 48 個，與筆數上限相同）；不含任何欄位原文。
--   舊版用戶端與舊 Edge 只讀 ok／saved，多的鍵被忽略。
-- 全部都壞（名單非空、收下的是空的）：不寫任何東西，回成功＋saved 0＋dropped。
-- 授權、SECURITY DEFINER、search_path、revoke／grant 都不動。
-- 部署順序：migration → Edge（Edge 自己也先丟壞的那一列，兩邊規則相同；提早上任何一步都不會壞）。電腦端的 asn-cli 也先丟壞的那一列，不依賴後台。
-- 回復：supabase/sql/rollback/20261129700000_usage_report_drop_bad_row_down.sql（函式換回上一版原文，壞一列又整批退回）。
begin;

create or replace function public.asn_relay_usage_report(p_node text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r jsonb;
  f text;
  v_hour timestamptz;
  v_n integer := 0;
  v_fields text[] := array['input_tokens','cache_read_tokens','cache_creation_tokens','output_tokens','tasks_ok','tasks_failed','rounds'];
  v_good jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_reason text;
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 48 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- #2512：一列一列檢查，壞的那一列只丟那一列（記下原因代碼），好的留下來照寫
  for r in select * from jsonb_array_elements(p_rows) loop
    v_reason := null;
    if coalesce(jsonb_typeof(r), '') <> 'object' then
      v_reason := 'not_object';
    elsif coalesce(jsonb_typeof(r->'hour'), '') <> 'string' then
      v_reason := 'bad_hour';
    else
      begin
        v_hour := (r->>'hour')::timestamptz;
      exception when others then
        v_reason := 'bad_hour';
      end;
      if v_reason is null
         and (v_hour <> date_trunc('hour', v_hour) or v_hour < timestamptz '2020-01-01' or v_hour > now() + interval '1 hour') then
        v_reason := 'bad_hour';
      end if;
      if v_reason is null then
        foreach f in array v_fields loop
          if coalesce(jsonb_typeof(r->f), '') <> 'number' or (r->>f) !~ '^[0-9]{1,15}$' then
            v_reason := 'bad_count';
            exit;
          end if;
        end loop;
      end if;
    end if;
    if v_reason is null then
      v_good := v_good || jsonb_build_array(r);
    else
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  for r in select * from jsonb_array_elements(v_good) loop
    insert into relay.node_usage_hourly as u (node, hour, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens, tasks_ok, tasks_failed, rounds, updated_at)
    values (p_node, (r->>'hour')::timestamptz, (r->>'input_tokens')::bigint, (r->>'cache_read_tokens')::bigint, (r->>'cache_creation_tokens')::bigint,
            (r->>'output_tokens')::bigint, (r->>'tasks_ok')::bigint, (r->>'tasks_failed')::bigint, (r->>'rounds')::bigint, now())
    on conflict (node, hour) do update set
      input_tokens = excluded.input_tokens, cache_read_tokens = excluded.cache_read_tokens, cache_creation_tokens = excluded.cache_creation_tokens,
      output_tokens = excluded.output_tokens, tasks_ok = excluded.tasks_ok, tasks_failed = excluded.tasks_failed, rounds = excluded.rounds, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n)
  || case when jsonb_array_length(v_reasons) > 0
       then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
       else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_usage_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_usage_report(text, jsonb) to service_role;

commit;
