-- #3083 「在等你選」的通知記下在講哪一位夥伴，畫面才跳得回那位的對話：後台部分。
--  1. relay.messages 加欄位 about_partner_id（不借用 from_partner_id：寄件的是「ASN 通知」，不是那位夥伴）。
--  2. asn_relay_waiting_notice 只在 permission、input、other、stuck_prompt、account_stuck 寫入；其他種類留空（上一版：20261208230000_handoff_wait_notice_topic.sql）。
--  3. 兩支收信函式回傳多帶這一欄（上一版：20261208233000_chat_note.sql、20261130300000_inbox_partner_id.sql）。
-- 不改寫既有資料（先前寄出的通知沒有這欄，照原樣顯示）。部署順序：只有資料庫；舊版用戶端不看這欄。
-- 回復：supabase/rollback/20261209000000_notice_about_partner_down.sql
begin;

alter table relay.messages add column if not exists about_partner_id text;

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
      -- 等本人選的那幾種記下在講哪一位（上面已確認是寄件這台自己的夥伴），畫面據此給「前往對話」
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
revoke all on function public.asn_relay_waiting_notice(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_waiting_notice(text, text, text, text, text, text) to service_role;

create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (m.kind is null or m.kind not like 'sys:%')
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[]) to service_role;

create or replace function public.asn_relay_inbox_agent(p_node text, p_agent text, p_partner_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then return '[]'::jsonb; end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox_agent(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox_agent(text, text, text) to service_role;

commit;
