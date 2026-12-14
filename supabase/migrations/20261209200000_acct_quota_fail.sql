-- #3196：電腦端額度讀不到時，把「失敗原因＋最後一次成功時間」經後台帶到手機「帳號」頁（後台這一段）。
-- 帳號回報（acct_report）的 accounts[] 裡，只有「這台目前登入的那個 Claude 帳號」那一列，在額度讀不到時多帶兩個選填欄位（與 login_failed、usable_at、sub_state 同一層）：
--   quota_fail   字串，只准 'timeout'、'rate_limited'、'login_expired'、'unavailable' 四個值。
--   quota_ok_at  該台最後一次成功讀到額度的時間，UTC 到秒的 ISO（YYYY-MM-DDTHH:MM:SSZ，與 usable_at 同格式），選填，只會和 quota_fail 一起出現。
-- 語意是「只在有問題時才帶，沒帶就是恢復」（跟 login_failed 一樣；不像 sub_state「沒帶就沿用上次」）：
--   asn_relay_acct_report 每次整列覆寫，所以恢復後（回報不再帶這兩個欄位）存著的欄位自然消失，不需要任何清除動作。
-- 換掉兩支函式，其餘本體與線上現行版逐字相同（回報＝20261129400000_acct_report_drop_bad_entry.sql 版；讀出＝20261122200000_acct_sub_state.sql 版）：
--  1. asn_relay_acct_report（寫 relay.asn_accounts，每台電腦一列）：逐欄重組時多收這兩個欄位，只存 claude 的帳號。
--     不合法只丟欄位、不丟整列、不回 bad_request、回應不帶 dropped（所以不走 asn_relay_acct_row_reason，那支是「不合規就丟整列」）：
--       quota_fail 不是上述四個字串之一 → 這兩個欄位都不存（quota_ok_at 沒有 quota_fail 就沒有意義）；
--       quota_ok_at 不是 YYYY-MM-DDTHH:MM:SSZ、或那天根本不存在（例如 02-30）→ 只丟 quota_ok_at，quota_fail 照存。
--     時間範圍（2020 年以後、不晚於現在 10 分鐘）由 Edge 先擋（同 usable_at）；這裡只檢查格式與日期存在。
--  2. asn_relay_acct_roster（讀出）：claude 帳號的 nodes[] 每一筆，有值時多輸出 quota_fail 與 quota_ok_at；
--     沒有時「鍵不存在」（不輸出 null），舊畫面看起來與改之前完全相同。讀出時再擋一次白名單（存著的值不在四個之內、或 quota_ok_at 不是字串就不輸出）。
--     gemini／minimax 的分支（讀自 asn_user_accounts.nodes）不動。
-- asn_relay_acct_row_reason、asn_relay_acct_quota 不動：前者是「整列合規」的判斷（壞一個欄位就丟整列，與本次「只丟欄位」的原則相反）；
--   後者在沒有額度百分比時整個回空物件（額度讀不到時正是這種情況），放進去會被連帶丟掉；與 login_failed／sub_state 當年相同，在回報函式直接處理。
-- 權限：兩支都 create or replace（security definer、search_path 空照舊），最後照現況 revoke public／anon／authenticated、只 grant service_role；沒有放寬任何權限。
-- 沒有改資料表：不加欄位、不搬資料，只換函式本體（值存在既有的 jsonb 裡）。
-- 相容：
--   - 舊版電腦端不帶這兩個欄位：存著的清單與讀出的 nodes 與改之前完全相同（鍵不存在）；
--   - 新版電腦端打到還沒套這支的後台：舊函式逐欄重組，不認得的欄位直接沒有，不會回 400；
--   - 舊版後台函式搭新版 Edge：Edge 已先驗證過這兩個欄位，舊函式把它們丟掉，不會壞；
--   - acct_list（asn_relay_acct_list）原樣回傳存著的清單，所以會多帶這兩個鍵（與 login_failed、sub_state、usable_at 同一條路）；讀它的用戶端不認得的鍵會忽略。
-- 部署順序：本 migration → Edge → 電腦端 → 畫面。任何一步提早上都不會壞（部署前先在群組說）。
--   部署：npx supabase db query --linked -f supabase/migrations/20261209200000_acct_quota_fail.sql
-- 回復：supabase/rollback/20261209200000_acct_quota_fail_down.sql（兩支換回上一版本體；已存的欄位留在 jsonb 裡，舊函式不讀，下一次回報就整列覆寫掉，無害）。
begin;

-- asn_relay_acct_report(text, jsonb)（上一版：20261129400000_acct_report_drop_bad_entry.sql）
create or replace FUNCTION public.asn_relay_acct_report(p_node text, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_old jsonb;
  v_sub text;
  v_prev text;
  v_alerts text[] := '{}';
  v_email text;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_reason text;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- 這台上一次回報存的清單：訂閱狀態「沒帶」時沿用它（見上方說明）
  select accounts into v_old from relay.asn_accounts where node = p_node for update;
  v_old := coalesce(v_old, '[]'::jsonb);
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    -- #2510：不合規的那一列只丟那一列（規則在 asn_relay_acct_row_reason），其餘照收
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok'], true);
    if v_reason is not null then
      if jsonb_array_length(v_dropped) < 20 then
        v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
        v_reasons := v_reasons || jsonb_build_array(v_reason);
      end if;
      continue;
    end if;
    -- 訂閱狀態（只有 claude）：只有確定的 active／lapsed 會覆寫；帶 unknown（電腦端這輪判不出來）或沒帶（舊版用戶端）
    -- 都沿用這台上次存的確定值（二審：讀不到不代表恢復了，不然帳號卡和通知會來回跳），沒有就不存
    v_sub := null;
    v_prev := null;
    if v_row->>'vendor' = 'claude' then
      -- 這台上次存的同帳號值（沒有＝從沒存過），拿來判斷是不是「非失效 → 失效」的轉換
      select e->>'sub_state' into v_prev from jsonb_array_elements(v_old) e
        where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email') limit 1;
      v_sub := case when v_row->>'sub_state' in ('active', 'lapsed') then v_row->>'sub_state' else (
        select e->>'sub_state' from jsonb_array_elements(v_old) e
          where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email')
            and e->>'sub_state' in ('active', 'lapsed') limit 1) end;
      -- 轉換：存進去的是 lapsed，上次不是 lapsed（active 或從沒存過）；同一份回報同一個 email 只記一次。這裡只記下來，整份驗證完、寫入之後才寄
      if v_sub = 'lapsed' and v_prev is distinct from 'lapsed' and not (lower(v_row->>'email') = any(v_alerts)) then
        v_alerts := v_alerts || lower(v_row->>'email');
      end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'vendor', v_row->>'vendor', 'email', v_row->>'email', 'plan', coalesce(v_row->>'plan', ''), 'current', coalesce((v_row->>'current')::boolean, false))
      || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
      || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' and v_row ? 'usable_at' then jsonb_build_object('usable_at', v_row->>'usable_at') else '{}'::jsonb end
      -- #3196：額度讀不到的原因（只有 claude、只在有問題時才帶，沒帶就是恢復：整列覆寫，不沿用上次）。不合法只丟欄位，不丟整列
      || case when v_row->>'vendor' = 'claude' and jsonb_typeof(v_row->'quota_fail') = 'string'
                and v_row->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')
           then jsonb_build_object('quota_fail', v_row->>'quota_fail')
             || case when jsonb_typeof(v_row->'quota_ok_at') = 'string'
                       and (v_row->>'quota_ok_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
                       and public.asn_relay_acct_iso(v_row->'quota_ok_at') = v_row->>'quota_ok_at'
                  then jsonb_build_object('quota_ok_at', v_row->>'quota_ok_at') else '{}'::jsonb end
           else '{}'::jsonb end
      || case when v_sub is not null then jsonb_build_object('sub_state', v_sub) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' then public.asn_relay_acct_quota(v_row) else '{}'::jsonb end);
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  -- 回報不是空的、但一列都沒收下：不動這台已存的清單（不然一份全壞的回報會把清單清空）、不寄通知
  if jsonb_array_length(v_out) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'mail_ids', '[]'::jsonb, 'bell_topics', '[]'::jsonb) || v_extra;
  end if;
  insert into relay.asn_accounts (node, accounts, updated_at) values (p_node, v_out, now())
    on conflict (node) do update set accounts = excluded.accounts, updated_at = excluded.updated_at;
  -- 寄通知：每個轉換一封，經既有的 asn_relay_send_notice（主題 subscription，每台每小時 3 則）；收件人與擁有者檢查都在裡面。
  -- 寄失敗、被限流都不影響回報結果；只有真的寄出（notify = sent）的信才回 id 給 Edge 推播
  if coalesce(array_length(v_alerts, 1), 0) > 0 then
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_computer from relay.nodes where id = p_node;
    v_computer := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
    foreach v_email in array v_alerts loop
      v_body := v_computer || '：Claude 訂閱已失效' || E'\n'
        || '帳號 ' || v_email || ' 的訂閱已失效，這台的 Claude 夥伴會停擺。請到「設備與帳號」切換帳號或續訂。';
      -- 二審：寄信丟例外（例如 asn_relay_send_notice 裡的 raise）不能讓整份回報回滾——回滾後下一輪又判成轉換、又丟，
      -- 這台的帳號回報就永遠寫不進去。所以寄信包在自己的子交易裡：失敗只記警告（原文進資料庫 log），回報照樣寫入、回 ok
      begin
        v_res := public.asn_relay_send_notice(p_node, 'subscription', v_body, 3, interval '1 hour');
        if v_res is not null and not (v_res ? 'error') and v_res ->> 'notify' = 'sent' then
          if v_res -> 'send' ->> 'id' is not null then
            v_ids := v_ids || to_jsonb(v_res -> 'send' ->> 'id');
          end if;
          v_topics := v_topics || case when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics' else '[]'::jsonb end;
        end if;
      exception when others then
        raise warning 'asn_relay_acct_report: 訂閱失效通知寄送失敗（node=%）：%', p_node, sqlerrm;
      end;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_out), 'mail_ids', v_ids, 'bell_topics', v_topics) || v_extra;
end;
$function$;

-- asn_relay_acct_roster(text, uuid)（上一版：20261122200000_acct_sub_state.sql）
create or replace function public.asn_relay_acct_roster(p_actor text, p_signed_user uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  return jsonb_build_object(
    'now', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
          'vendor', u.vendor, 'account', u.account, 'plan', u.plan, 'windows', u.windows,
          'seen_at', to_char(u.seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'seen_node', u.seen_node, 'shared', u.share_hash is not null,
          'nodes', case when u.vendor in ('gemini', 'minimax') then coalesce((
            -- Gemini 不在舊表：從這個帳號自己記的那幾台取（#374）
            select jsonb_agg(jsonb_build_object(
                'node', e->>'node', 'current', coalesce(e->'current' = 'true'::jsonb, false), 'reported_at', e->>'reported_at',
                'login_failed', coalesce(e->'login_failed' = 'true'::jsonb, false), 'login_incomplete', coalesce(e->'login_incomplete' = 'true'::jsonb, false),
                'sub_state', coalesce(e->>'sub_state', 'unknown')) order by e->>'node')
              from jsonb_array_elements(u.nodes) e
              join relay.nodes n on n.id = e->>'node'
              where n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)), '[]'::jsonb)
          else coalesce((
            select jsonb_agg(jsonb_build_object(
                'node', a.node, 'current', coalesce((e->>'current')::boolean, false),
                'reported_at', to_char(a.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                'login_failed', coalesce(e->'login_failed' = 'true'::jsonb, false), 'login_incomplete', coalesce(e->'login_incomplete' = 'true'::jsonb, false),
                'sub_state', coalesce(e->>'sub_state', 'unknown'))
                -- #3196：額度讀不到的原因（只有 claude、只在有值時才輸出；沒有時鍵不存在，不輸出 null）；讀出再擋一次白名單
                || case when u.vendor = 'claude' and e->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')
                     then jsonb_build_object('quota_fail', e->>'quota_fail')
                       || case when jsonb_typeof(e->'quota_ok_at') = 'string' then jsonb_build_object('quota_ok_at', e->>'quota_ok_at') else '{}'::jsonb end
                     else '{}'::jsonb end order by a.node)
              from relay.asn_accounts a
              join relay.nodes n on n.id = a.node
              cross join lateral jsonb_array_elements(a.accounts) e
              where n.owner_user = p_signed_user and public.asn_user_owns_node(p_signed_user, n.id)
                and e->>'vendor' = u.vendor and e->>'email' = u.account), '[]'::jsonb) end)
        order by u.vendor, u.account)
        from relay.asn_user_accounts u
        where u.user_id = p_signed_user and u.seen_at > now() - interval '30 days'), '[]'::jsonb));
end;
$function$;

revoke all on function public.asn_relay_acct_report(text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_acct_roster(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_report(text, jsonb) to service_role;
grant execute on function public.asn_relay_acct_roster(text, uuid) to service_role;

commit;
