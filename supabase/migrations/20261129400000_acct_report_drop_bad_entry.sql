-- #2510：電腦端回報帳號列表（acct_report）裡有一個帳號不合規則，不再整份回 bad_request，
-- 改成「只丟那一個帳號、其餘照收、照回成功」，做法與 #2498／#2500（名單）、#2505（夥伴編號同步）相同。
-- 換掉兩支函式（兩條寫入路徑，拒收規則一致）：
--   asn_relay_acct_report（寫 relay.asn_accounts；上一版 20261124100000_unnamed_device_label.sql）
--   asn_relay_acct_roster_report（寫 relay.asn_user_accounts；上一版 20261122200000_acct_sub_state.sql）
-- 新增兩支小函式，兩條路徑共用，規則只寫一份：
--   asn_relay_acct_row_reason(列, 可收廠牌, 嚴格與否)：回「這一列為什麼不合規」的原因代碼，合規回 null。
--   asn_relay_acct_row_ident(列)：被丟的那一列的識別（廠牌/email，清掉控制字元、最多 80 字；不是物件回空字串）。
-- 驗的規則一個字都沒改（一列一列照舊判斷）：
--   列要是物件；vendor 在可收清單內（acct_report：claude／codex／grok，名單：再加 gemini／minimax）；email 過 asn_relay_acct_email_ok；
--   plan（有帶就要是 30 字內、無控制字元的字串）；login_failed／login_incomplete／sub_state 的型別與值；
--   acct_report 另外檢查 current 是布林、usable_at 的格式（名單寫入照舊不查這兩個，嚴格＝true 才查）。
--   不合的那一列算不合規，只是現在只丟它。名單層級照舊整份 bad_request：不是陣列或超過 20 筆。
-- 額度（asn_relay_acct_quota）、訂閱失效通知、sub_state 沿用等其餘邏輯逐字照舊。
-- 原因代碼：not_object、bad_vendor、bad_email、bad_plan、bad_flag（current／login_failed／login_incomplete）、bad_usable_at、bad_sub_state。
-- 回應：照原本成功格式不變；有丟東西時才多兩個頂層鍵（沒丟任何一列就完全不帶，成功回應與改之前逐字相同）：
--   dropped          字串陣列＝被丟掉那幾列的識別（廠牌/email），最多 20 筆（依原順序）、每筆 80 字。
--   dropped_reasons  字串陣列＝對應的原因代碼，與 dropped 同順序、同長度。
--   舊版用戶端與舊 Edge 只讀 ok／count／mail_ids／bell_topics，多的鍵被忽略。
-- 全部列都不合規（名單非空、收下的是空的）：不寫任何表、不動這台已存的清單、不寄通知，回成功（count 0）並列出 dropped。
--   （空名單 [] 照舊視為「這台現在沒有帳號」，照舊寫入。）
-- 授權、SECURITY DEFINER、search_path 都不動；新增的兩支小函式只給 service_role。沒有改資料表。
-- 部署順序：migration → Edge（Edge 自己也先丟壞的那一列，兩邊規則相同；提早上任何一步都不會壞）。電腦端不用動（它也不認得就忽略）。
-- 回復：supabase/sql/rollback/20261129400000_acct_report_drop_bad_entry_down.sql（兩支換回原文、drop 兩支小函式；回復後壞一列又整份退回，與改之前相同）。
begin;

create or replace function public.asn_relay_acct_row_reason(p_row jsonb, p_vendors text[], p_strict boolean)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when p_row is null or jsonb_typeof(p_row) <> 'object' then 'not_object'
    when p_row->>'vendor' is null or not (p_row->>'vendor' = any (p_vendors)) then 'bad_vendor'
    when not coalesce(public.asn_relay_acct_email_ok(p_row->>'email'), false) then 'bad_email'
    when p_row ? 'plan' and (jsonb_typeof(p_row->'plan') <> 'string' or char_length(p_row->>'plan') > 30 or (p_row->>'plan') ~ '[[:cntrl:]]') then 'bad_plan'
    when (p_strict and p_row ? 'current' and jsonb_typeof(p_row->'current') <> 'boolean')
      or (p_row ? 'login_failed' and jsonb_typeof(p_row->'login_failed') <> 'boolean')
      or (p_row ? 'login_incomplete' and jsonb_typeof(p_row->'login_incomplete') <> 'boolean') then 'bad_flag'
    when p_strict and p_row ? 'usable_at' and (jsonb_typeof(p_row->'usable_at') <> 'string' or (p_row->>'usable_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$') then 'bad_usable_at'
    when p_row ? 'sub_state' and (jsonb_typeof(p_row->'sub_state') <> 'string' or (p_row->>'sub_state') not in ('active', 'lapsed', 'unknown')) then 'bad_sub_state'
  end;
$function$;

create or replace function public.asn_relay_acct_row_ident(p_row jsonb)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case when jsonb_typeof(p_row) = 'object'
    then left(regexp_replace(coalesce(p_row->>'vendor', '') || '/' || coalesce(p_row->>'email', ''), '[[:cntrl:]]', '', 'g'), 80)
    else '' end;
$function$;

-- asn_relay_acct_report(text, jsonb)（上一版：20261124100000_unnamed_device_label.sql）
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

-- asn_relay_acct_roster_report(text, jsonb)（上一版：20261122200000_acct_sub_state.sql）
create or replace function public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_now timestamptz := now();
  v_row jsonb;
  v_vendor text;
  v_email text;
  v_plan text;
  v_new jsonb;
  v_merged jsonb;
  v_w jsonb;
  v_o jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_count int := 0;
  v_gemini text[] := '{}';
  v_reason text;
  v_kept jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_user from relay.nodes where id = p_node and status = 'active';
  if v_user is null or not public.asn_user_owns_node(v_user, p_node) then
    return jsonb_build_object('error', 'not_claimed');
  end if;
  -- #2510：先逐列檢查（規則在 asn_relay_acct_row_reason，跟舊的 asn_relay_acct_report 同一套），不合規的那一列只丟那一列，其餘照收
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok', 'gemini', 'minimax'], false);
    if v_reason is null then
      v_kept := v_kept || jsonb_build_array(v_row);
    elsif jsonb_array_length(v_dropped) < 20 then
      v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  -- 回報不是空的、但一列都沒收下：什麼都不寫（下面「這次回報沒有的 gemini 帳號」那段也不跑，免得把這台的格子全拿掉）
  if jsonb_array_length(v_kept) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'skipped', '[]'::jsonb) || v_extra;
  end if;
  p_accounts := v_kept;
  -- 依 (vendor, email) 的順序逐筆鎖，兩台電腦以相反順序回報同兩個帳號時不會互等成死結（#524 審查）
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by e->>'vendor', lower(e->>'email'), i loop
    v_vendor := v_row->>'vendor';
    v_email := v_row->>'email';
    v_plan := btrim(coalesce(v_row->>'plan', ''));
    v_new := case
      when v_row ? 'windows' then public.asn_relay_acct_windows_clean(v_vendor, v_row->'windows', p_node, v_now)
      else '[]'::jsonb end;
    -- 沒帶 windows、或帶了但清完一窗都不剩：Claude 退回舊四欄（#524 審查）
    if v_vendor = 'claude' and v_new = '[]'::jsonb then
      v_new := public.asn_relay_acct_legacy_windows(v_row, p_node);
      -- 舊四欄轉來的讀取時間也照 windows 的規則：比後台現在還晚的記成現在（不丟），免得之後正常的讀數被它擋掉
      select coalesce(jsonb_agg(jsonb_set(e, '{read_at}', to_jsonb(to_char(least((e->>'read_at')::timestamptz, v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) order by i), '[]'::jsonb)
        into v_new from jsonb_array_elements(v_new) with ordinality t(e, i);
    end if;
    insert into relay.asn_user_accounts (user_id, vendor, account, plan, seen_node)
      values (v_user, v_vendor, v_email, v_plan, p_node)
      on conflict (user_id, vendor, account) do nothing;
    select windows into v_merged from relay.asn_user_accounts
      where user_id = v_user and vendor = v_vendor and account = v_email for update;
    -- 每個窗各取讀取時間最新的那筆：進來的比存著的舊就不蓋（回原因代碼 older_read），同一秒以進來的為準。
    -- 不看重置時間、不看是哪一台送的；舊版用戶端的舊欄位（legacy_windows）走同一條路，所以蓋不掉較新的讀數。
    for v_w in select e from jsonb_array_elements(v_new) with ordinality t(e, i) order by i loop
      select e into v_o from jsonb_array_elements(v_merged) e where e->>'name' = v_w->>'name' limit 1;
      if v_o is null then
        v_merged := v_merged || jsonb_build_array(v_w);
      elsif (v_w->>'read_at') < coalesce(public.asn_relay_acct_iso(v_o->'read_at'), '') then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('vendor', v_vendor, 'window', v_w->>'name', 'reason', 'older_read'));
      else
        select jsonb_agg(case when e->>'name' = v_w->>'name' then v_w else e end order by i) into v_merged
          from jsonb_array_elements(v_merged) with ordinality t(e, i);
      end if;
    end loop;
    -- 新版用戶端（列裡有 windows、沒有任何舊四欄鍵）每次回報就是這個帳號現在有的窗：這次沒帶的窗從後台拿掉
    -- （例如方案拿掉 5 小時限制後不再有 five_hour）。上面「較舊不蓋較新」照舊：這次有帶的窗，被擋時維持存著的。
    -- windows 是空的（這次讀不到）不算「都沒有了」，不動。舊版用戶端（列裡有舊四欄）不套用，只更新有帶的窗。
    if v_vendor = 'claude' and v_row ? 'windows' and v_new <> '[]'::jsonb
       and not (v_row ?| array['five_hour_pct', 'weekly_pct', 'reset_at', 'at', 'five_reset_at', 'week_reset_at']) then
      select coalesce(jsonb_agg(e order by i), '[]'::jsonb) into v_merged
        from jsonb_array_elements(v_merged) with ordinality t(e, i)
        where exists (select 1 from jsonb_array_elements(v_new) n where n->>'name' = e->>'name');
    end if;
    if jsonb_array_length(v_merged) > 4 then
      select jsonb_agg(s.e order by s.i) into v_merged from (
        select e, i from jsonb_array_elements(v_merged) with ordinality t(e, i) order by e->>'read_at' desc, i limit 4) s;
    end if;
    update relay.asn_user_accounts
      set windows = v_merged, plan = case when v_plan <> '' then v_plan else plan end,
          seen_at = v_now, seen_node = p_node, updated_at = v_now
      where user_id = v_user and vendor = v_vendor and account = v_email;
    -- Gemini 哪台在用（#374）：把這台的那一格換成這次回報的（current 照電腦端；最多留 20 台，新的在前）
    if v_vendor in ('gemini', 'minimax') then
      v_gemini := v_gemini || (v_vendor || chr(10) || v_email);
      update relay.asn_user_accounts
        set nodes = (select coalesce(jsonb_agg(x.e order by x.k), '[]'::jsonb) from (
            select e, k from (
              select (jsonb_build_object('node', p_node, 'current', coalesce(v_row->'current' = 'true'::jsonb, false),
                       'reported_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
                     || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
                     || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end) e, 0::bigint k
              union all
              select e, k from jsonb_array_elements(nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node
            ) a order by k limit 20) x)
        where user_id = v_user and vendor = v_vendor and account = v_email;
    end if;
    v_count := v_count + 1;
  end loop;
  -- 這次回報沒有的 gemini 帳號：這台已經不用了，拿掉這台的那一格
  update relay.asn_user_accounts u
    set nodes = (select coalesce(jsonb_agg(e order by k), '[]'::jsonb) from jsonb_array_elements(u.nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node)
    where u.user_id = v_user and u.vendor in ('gemini', 'minimax') and not ((u.vendor || chr(10) || u.account) = any(v_gemini))
      and exists (select 1 from jsonb_array_elements(u.nodes) e where e->>'node' = p_node);
  delete from relay.asn_user_accounts d
    using (select vendor, account from relay.asn_user_accounts where user_id = v_user
             order by seen_at desc, updated_at desc, created_at desc offset 100) x
    where d.user_id = v_user and d.vendor = x.vendor and d.account = x.account;
  return jsonb_build_object('ok', true, 'count', v_count, 'skipped', v_skipped) || v_extra;
end;
$function$;

revoke all on function public.asn_relay_acct_row_reason(jsonb, text[], boolean) from public, anon, authenticated;
revoke all on function public.asn_relay_acct_row_ident(jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_acct_report(text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_acct_roster_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_row_reason(jsonb, text[], boolean) to service_role;
grant execute on function public.asn_relay_acct_row_ident(jsonb) to service_role;
grant execute on function public.asn_relay_acct_report(text, jsonb) to service_role;
grant execute on function public.asn_relay_acct_roster_report(text, jsonb) to service_role;

commit;
