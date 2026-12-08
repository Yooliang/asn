-- #3062 「換班接手在等子代理」的通知從「卡住」改歸「交接」：後台部分。
--  1. asn_relay_waiting_notice 的 p_kind = 'handoff_wait' 改用自己的通知種類 notice:handoff_wait（原本和等待確認共用 notice:waiting），名額跟著分開算。
--     內文與其他 p_kind 的行為與上一版逐字相同（上一版：20261207210000_other_account_auto.sql）。
--  2. relay.web_denied_notice 多收這個新種類：網頁版原本就收不到這則，換種類後維持收不到。
-- 不改資料表、不改寫任何既有資料（先前寄出的通知維持原種類）。部署順序：只有資料庫。
-- 回復：supabase/rollback/20261208230000_handoff_wait_notice_topic_down.sql
begin;

-- 網頁不收的通知種類：比上一版（20261124210000_device_replace.sql）多加換班接手在等
create or replace function relay.web_denied_notice(p_kind text)
 returns boolean language sql immutable set search_path to ''
as $function$
  select p_kind in ('notice:login', 'notice:waiting', 'notice:device_key', 'notice:view', 'notice:waiting_login', 'notice:forward_stuck', 'notice:new_device', 'notice:handoff_wait');
$function$;
revoke all on function relay.web_denied_notice(text) from public, anon, authenticated;

create or replace function public.asn_relay_waiting_notice(p_node text, p_window text, p_kind text, p_detail text default null, p_tool text default null, p_partner_id text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_window text;
  v_what text;
  v_reason text;
  v_count text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_name text := p_window; -- 夥伴名；帶了夥伴編號就換成那位夥伴目前的名字，呼叫端給的名字不看
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_partner_id is not null then
    if p_partner_id !~ '^p_[0-9a-f]{20}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_name := relay.partner_name_on(p_node, p_partner_id);
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  v_window := left(btrim(regexp_replace(coalesce(v_name, ''), '[[:cntrl:]]', '', 'g')), 60);
  v_what := case p_kind when 'permission' then '在等你確認（權限' || case when p_tool ~ '^[A-Za-z0-9_.:-]{1,80}$' then '：' || p_tool else '' end || '）' when 'input' then '在等你回答' when 'other' then '在等你處理' when 'login' then 'Claude 登入過期，要重新登入' when 'forward_stuck' then '收發室轉交連續被擋' when 'forward_stuck_manual' then '收發室轉交連續被擋' when 'stuck_prompt' then '卡在確認框超過 5 分鐘' when 'handoff_wait' then '換班接手在等' when 'partner_down' then '不在了' when 'account_continued' then '停在換帳號的畫面，ASN 已替你選繼續' when 'account_stuck' then '停在換帳號的畫面，ASN 沒有按完' end;
  if v_window = '' or v_what is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('waiting_notice:' || p_node));
    if p_kind in ('forward_stuck', 'forward_stuck_manual') then
      v_reason := case p_detail
        when 'frame' then '帶了信件外框' when 'no_id' then '第一行沒有轉交編號' when 'missing_fields' then '缺少收件人或內容'
        when 'recipient_conflict' then '兩個收件人欄位不一致' when 'wrong_to' then '收件人填錯' when 'head_mismatch' then '抬頭和原信不一致'
        when 'not_in_flight' then '這封信已不在轉交中' when 'record_unreadable' then '轉交紀錄暫時讀不到' else '原因不明' end;
      v_count := case when p_tool ~ '^[0-9]{1,2}$' then p_tool else '多' end;
      if p_kind = 'forward_stuck' then
        v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || v_window || '」' || v_what || ' ' || v_count || ' 次（原因：' || v_reason || '），已自動換一輪新的對話；排隊中的信會在新的一輪重新轉交。';
      else
        v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || v_window || '」' || v_what || ' ' || v_count || ' 次（原因：' || v_reason || '），已自動換過 3 輪還是被擋，已停止自動換輪，需要人工處理（請重開這台的收發室）。';
      end if;
    elsif p_kind = 'login' then
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || v_window || '」' || v_what || '。';
    elsif p_kind = 'stuck_prompt' then
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what;
      -- 畫面片段：換行留著，其他控制字元換成空白，最多 600 字
      -- 先清理再判斷：只有 tab、換行、空白的片段清完是空的，就不接（btrim 不剪 tab 與換行）
      v_reason := left(btrim(regexp_replace(coalesce(p_detail, ''), '[\x01-\x09\x0b-\x1f\x7f]', ' ', 'g'), E' \n'), 600);
      if v_reason <> '' then
        v_body := v_body || E'\n' || v_reason;
      end if;
    elsif p_kind = 'handoff_wait' then
      -- N（子代理件數）與 M（已等分鐘）都只收純數字；轉成整數再轉回文字，去掉前導 0
      v_count := case when p_tool ~ '^[0-9]{1,3}$' and p_tool::int > 0 then p_tool::int::text else null end;
      v_reason := case when p_detail ~ '^[0-9]{1,4}$' then p_detail::int::text else null end;
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what
        || case when v_count is not null then ' ' || v_count || ' 個子代理做完' else '它把手上的工作做完' end
        || '，' || case when v_reason is not null then '已經等了 ' || v_reason || ' 分鐘。' else '已經等了好一陣子。' end
        || '子代理可能卡在確認框；要放行，可以到那台的工作管理員按『關閉視窗』，或回它的視窗處理確認框。';
    elsif p_kind = 'partner_down' then
      -- N（這次的夥伴人數）只收 1～3 位數字，大於 1 才寫「等 N 位」；轉成整數再轉回文字，去掉前導 0。p_detail 不寫進內文
      v_count := case when p_tool ~ '^[0-9]{1,3}$' then case when p_tool::int > 1 then p_tool::int::text end end;
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」'
        || case when v_count is not null
          then '等 ' || v_count || ' 位' || v_what || '，ASN 判斷不出是不是它們自己結束。寄給它們的信先留著；要接回請叫醒它們。'
          else v_what || '，ASN 判斷不出是不是它自己結束。寄給它的信先留著；要接回請叫醒它。' end;
    elsif p_kind in ('account_continued', 'account_stuck') then
      -- 固定內文，p_detail、p_tool 不寫進去
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what
        || case when p_kind = 'account_continued' then '。不想自動選，到設定頁關掉。' else '，請自己選。' end;
    else
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what || E'\n' || '已經等超過 2 分鐘。';
    end if;
    if p_kind = 'input' and btrim(coalesce(p_detail, '')) <> '' then
      v_body := v_body || E'\n' || left(btrim(regexp_replace(p_detail, '[[:cntrl:]]', ' ', 'g')), 600);
    end if;
    -- 登入過期、轉交被擋、換帳號畫面的兩種、換班等待各用自己的種類：名額（每節點每小時 6 封）與等待確認的 6 封分開算；卡在確認框、夥伴不在了沿用等待確認那一桶
    v_res := public.asn_relay_send_notice(p_node, case when p_kind = 'login' then 'waiting_login' when p_kind in ('forward_stuck', 'forward_stuck_manual') then 'forward_stuck' when p_kind = 'account_continued' then 'account_continued' when p_kind = 'account_stuck' then 'account_stuck' when p_kind = 'handoff_wait' then 'handoff_wait' else 'waiting' end, v_body, 6, interval '1 hour');
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_waiting_notice(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_waiting_notice(text, text, text, text, text, text) to service_role;

commit;
