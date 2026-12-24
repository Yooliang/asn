begin;

set local lock_timeout = '5s';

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
  v_id uuid;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_name text := p_window;
  v_code text;
  v_params jsonb;
  v_detail text;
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
  v_what := case p_kind when 'permission' then '在等你確認（權限' || case when p_tool ~ '^[A-Za-z0-9_.:-]{1,80}$' then '：' || p_tool else '' end || '）' when 'input' then '在等你回答' when 'other' then '在等你處理' when 'login' then 'Claude 登入過期，要重新登入' when 'forward_stuck' then '收發室轉交連續被擋' when 'forward_stuck_manual' then '收發室轉交連續被擋' when 'stuck_prompt' then case p_tool when 'trust' then '停在信任資料夾的詢問超過 5 分鐘' when 'external_imports' then '停在要不要匯入資料夾外的檔的詢問超過 5 分鐘' when 'question' then '在等你回答問題超過 5 分鐘' when 'question_view' then '在等你回答問題超過 5 分鐘' when 'plan_approval' then '停在計畫等你決定要不要開始超過 5 分鐘' when 'attention' then '停在要你選的畫面超過 5 分鐘' else '卡在確認框超過 5 分鐘' end when 'handoff_wait' then '換班接手在等' when 'account_continued' then '停在換帳號的畫面，ASN 已替你選繼續' when 'account_stuck' then '停在換帳號的畫面' end;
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
      v_reason := left(btrim(regexp_replace(coalesce(p_detail, ''), '[\x01-\x09\x0b-\x1f\x7f]', ' ', 'g'), E' \n'), 600);
      if v_reason <> '' then
        v_body := v_body || E'\n' || v_reason;
      end if;
    elsif p_kind = 'handoff_wait' then
      v_count := case when p_tool ~ '^[0-9]{1,3}$' and p_tool::int > 0 then p_tool::int::text else null end;
      v_reason := case when p_detail ~ '^[0-9]{1,4}$' then p_detail::int::text else null end;
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what
        || case when v_count is not null then ' ' || v_count || ' 個子代理做完' else '它把手上的工作做完' end
        || '，' || case when v_reason is not null then '已經等了 ' || v_reason || ' 分鐘。' else '已經等了好一陣子。' end
        || '子代理可能卡在確認框；要放行，可以到那台的工作管理員按『關閉視窗』，或回它的視窗處理確認框。';
    elsif p_kind in ('account_continued', 'account_stuck') then
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what
        || case when p_kind = 'account_continued' then '。不想自動選，到設定頁關掉。' else '，請自己選。' end;
    else
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what || E'\n' || '已經等超過 2 分鐘。';
    end if;
    if p_kind = 'input' and btrim(coalesce(p_detail, '')) <> '' then
      v_body := v_body || E'\n' || left(btrim(regexp_replace(p_detail, '[[:cntrl:]]', ' ', 'g')), 600);
    end if;
    v_params := jsonb_build_object('device', coalesce(nullif(v_computer, ''), relay.device_label(p_node)), 'name', v_window);
    if p_kind in ('forward_stuck', 'forward_stuck_manual') then
      v_code := 'notice.forward_stuck.' || case when p_kind = 'forward_stuck' then 'retried' else 'stopped' end;
      v_params := v_params || jsonb_build_object('times', case when p_tool ~ '^[0-9]{1,2}$' then p_tool else '@notice.forward_stuck.part_many' end,
        'reason', '@notice.forward_stuck.reason_' || case when p_detail in ('frame', 'no_id', 'missing_fields', 'recipient_conflict', 'wrong_to', 'head_mismatch', 'not_in_flight', 'record_unreadable') then p_detail else 'unknown' end);
    elsif p_kind = 'login' then
      v_code := 'notice.waiting_login.expired';
    elsif p_kind = 'handoff_wait' then
      v_code := 'notice.handoff_wait.waiting';
      v_params := v_params || jsonb_build_object('work', case when v_count is not null then '@notice.handoff_wait.part_agents' else '@notice.handoff_wait.part_work' end,
          'waited', case when v_reason is not null then '@notice.handoff_wait.part_minutes' else '@notice.handoff_wait.part_long' end)
        || case when v_count is not null then jsonb_build_object('agents', v_count) else '{}'::jsonb end
        || case when v_reason is not null then jsonb_build_object('minutes', v_reason) else '{}'::jsonb end;
    elsif p_kind = 'account_continued' then
      v_code := 'notice.account_continued.done';
    elsif p_kind = 'account_stuck' then
      v_code := 'notice.account_stuck.choose';
    elsif p_kind = 'permission' then
      v_code := 'notice.waiting.permission';
      v_params := v_params || case when p_tool ~ '^[A-Za-z0-9_.:-]{1,80}$' then jsonb_build_object('tool', '@notice.waiting.part_tool', 'tool_name', p_tool) else jsonb_build_object('tool', '') end;
    elsif p_kind = 'other' then
      v_code := 'notice.waiting.other';
    else
      v_code := 'notice.waiting.' || case when p_kind = 'input' then 'input'
        else 'stuck_' || case when p_tool in ('trust', 'external_imports', 'question', 'plan_approval', 'attention') then p_tool when p_tool = 'question_view' then 'question' else 'prompt' end end;
      v_detail := case when p_kind = 'stuck_prompt' then nullif(v_reason, '')
        when btrim(coalesce(p_detail, '')) <> '' then left(btrim(regexp_replace(p_detail, '[[:cntrl:]]', ' ', 'g')), 600) end;
      v_params := v_params || case when v_detail is not null then jsonb_build_object('detail', '@notice.waiting.part_detail', 'detail_text', v_detail) else jsonb_build_object('detail', '') end;
    end if;
    v_res := public.asn_relay_send_notice(p_node, case when p_kind = 'login' then 'waiting_login' when p_kind in ('forward_stuck', 'forward_stuck_manual') then 'forward_stuck' when p_kind = 'account_continued' then 'account_continued' when p_kind = 'account_stuck' then 'account_stuck' when p_kind = 'handoff_wait' then 'handoff_wait' else 'waiting' end, v_body, 6, interval '1 hour',
      v_code, v_params);
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
      if p_partner_id is not null and p_kind in ('permission', 'input', 'other', 'stuck_prompt', 'account_stuck') then
        v_id := nullif(coalesce(v_res -> 'send' ->> 'id', v_res -> 'send' ->> 'fanout_id'), '')::uuid;
        update relay.messages set about_partner_id = p_partner_id
          where from_node = p_node and (id = v_id or fanout_id = v_id);
      end if;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

commit;
