-- 回復 20261130740000_term_perm_notice_partner_id.sql（#2479 B4）：
--   asn_relay_term_view_start（九個參數）換回 20261108100000、asn_relay_term_view_pending 換回 20261109120000、
--   asn_relay_perm_req_create（九個參數）換回 20261119200000、asn_relay_perm_req_list 換回 20261114100000、
--   asn_relay_perm_req_take 換回 20261105130000、asn_relay_waiting_notice 換回 20261130200000、
--   asn_relay_compact_notice 換回 20261124100000、asn_relay_set_partner_avatar 換回 20261028220000 的原文；拿掉 relay.partner_name_on。
-- relay.term_views.partner_id、relay.perm_requests.partner_id 兩欄留著不拿掉：舊版函式不讀不寫它們，已經記下的值原樣保留；本張可以再套一次。
-- 順序：
--   1. relay 函式已經換成本張版本的話，先把 relay 函式換回上一版（上一版不送 p_partner_id；不換回的話，帶夥伴編號的要求會回錯）。
--   2. 要退到更早的版本時，本檔最先跑，再跑 20261130500000、20261130200000 與更早各支的回復檔。
--      沒先跑本檔就跑更早那些改同一批函式的回復檔，會變成同名兩支、舊呼叫分不出要叫哪一支；
--      沒先跑本檔就跑 20261130500000 的回復檔，本張的函式會找不到三個參數的 relay.partner_resolve。
begin;

drop function if exists public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text);
-- asn_relay_term_view_start（原定義：20261108100000_term_view_scope.sql）
create or replace function public.asn_relay_term_view_start(p_actor text, p_signed_user uuid, p_id uuid, p_to_node text, p_window_name text, p_d_eph_pub text, p_d_sig text, p_expires_at timestamptz, p_scope text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_topic text;
  v_bell text;
  v_to_pub text;
  v_max int;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_id is null or p_to_node is null or p_to_node = p_actor
     or p_window_name is null or char_length(p_window_name) not between 1 and 64 or p_window_name ~ '[[:cntrl:]]'
     or p_d_eph_pub is null or p_d_eph_pub !~ '^[A-Za-z0-9_-]{43}$'
     or p_d_sig is null or p_d_sig !~ '^[A-Za-z0-9_-]+$' or char_length(p_d_sig) not between 86 and 700
     or p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '10 minutes 30 seconds'
     or p_scope is null or p_scope not in ('view', 'input') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_signed_user, p_to_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_term_view_expire();
  -- 同一台 T 的發起排隊做：不鎖的話，兩台 D 同時發起都會通過下面的上限檢查（打字每台 T 只能 1 個就沒用了）
  perform pg_advisory_xact_lock(hashtext('term_view_start:' || p_to_node));
  if exists (select 1 from relay.term_views where id = p_id) then
    return jsonb_build_object('error', 'bad_request');   -- session id 不能重用
  end if;
  -- D 重開後再發起同一個視窗、同一種：舊的那筆已經沒有人在用，結束它再開新的
  update relay.term_views
    set status = 'ended', end_reason = 'viewer_ended', ended_at = now(), topic = null, d_eph_pub = null, d_sig = null, t_eph_pub = null, t_sig = null
    where from_node = p_actor and to_node = p_to_node and window_name = p_window_name and scope = p_scope and status <> 'ended';
  v_max := case p_scope when 'input' then 1 else 3 end;
  if (select count(*) from relay.term_views where to_node = p_to_node and scope = p_scope and status <> 'ended') >= v_max then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.term_views where from_node = p_actor and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select bell_topic into v_bell from relay.nodes where id = p_to_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select sign_pub into v_to_pub from relay.device_keys where node = p_to_node;
  if not found then
    return jsonb_build_object('error', 'no_key');
  end if;
  v_topic := case p_scope when 'input' then 'ti_' else 'tv_' end
    || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into relay.term_views (id, from_node, to_node, window_name, scope, topic, d_eph_pub, d_sig, expires_at)
    values (p_id, p_actor, p_to_node, p_window_name, p_scope, v_topic, p_d_eph_pub, p_d_sig, p_expires_at);
  return jsonb_build_object('id', p_id, 'topic', v_topic, 'bell_topic', v_bell, 'to_pub', v_to_pub, 'scope', p_scope);
end;
$function$;
revoke all on function public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text) to service_role;

-- asn_relay_term_view_pending（原定義：20261109120000_mobile_view_platform.sql）
create or replace function public.asn_relay_term_view_pending(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_req jsonb;
  v_act jsonb;
begin
  perform public.asn_relay_term_view_expire();
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'scope', v.scope, 'from_node', v.from_node, 'from_name', n.name, 'from_pub', k.sign_pub, 'from_platform', case when k.platform = 'android' or n.platform in ('android', 'ios') then 'android' else 'desktop' end,
      'window_name', v.window_name, 'topic', v.topic,
      'd_eph_pub', v.d_eph_pub, 'd_sig', v.d_sig, 'expires_s', extract(epoch from v.expires_at)::bigint) order by v.created_at), '[]'::jsonb)
    into v_req
    from relay.term_views v join relay.nodes n on n.id = v.from_node join relay.device_keys k on k.node = v.from_node
    where v.to_node = p_node and v.status = 'requested';
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'scope', v.scope, 'status', v.status, 'viewer_stale', v.viewer_seen_at < now() - interval '90 seconds')), '[]'::jsonb)
    into v_act
    from relay.term_views v
    where v.to_node = p_node and v.status in ('accepted', 'watching', 'paused');
  return jsonb_build_object('requests', v_req, 'active', v_act);
end;
$function$;
revoke all on function public.asn_relay_term_view_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_pending(text) to service_role;

drop function if exists public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text);
-- asn_relay_perm_req_create（原定義：20261119200000_web_sessions.sql）
create or replace function public.asn_relay_perm_req_create(p_node text, p_window_name text, p_prompt_text text, p_complete boolean, p_options jsonb, p_hash text,
  p_options_full jsonb, p_risk jsonb, p_full_len integer)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t uuid;
  v_owner uuid;
  v_topics jsonb;
  v_id uuid;
  v_exp timestamptz;
  v_opts jsonb := '[]'::jsonb;
  v_full jsonb := null;
  v_risk jsonb := null;
  v_codes jsonb := '[]'::jsonb;
  v_uncertain boolean := false;
  v_seen int[] := '{}';
  v_o jsonb;
  v_c jsonb;
  v_kind text;
  c_known constant text[] := array['delete_recursive','git_destructive','disk_system','remote_exec','secret_path','privilege','db_destructive','outside_cwd'];
begin
  -- relay 舊格式（其他框、舊電腦）會把 null 傳成 JSON 的 null：當成沒帶，不能回 bad_request（asn真 審查必修 3）
  if jsonb_typeof(p_options_full) = 'null' then
    p_options_full := null;
  end if;
  if jsonb_typeof(p_risk) = 'null' then
    p_risk := null;
  end if;
  select tenant_id, owner_user into v_t, v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_window_name is null or char_length(p_window_name) not between 1 and 64 or p_window_name ~ '[[:cntrl:]]'
     or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
     or p_prompt_text is null or char_length(btrim(p_prompt_text)) = 0 or char_length(p_prompt_text) > 16000
     or p_options is null or jsonb_typeof(p_options) <> 'array' or jsonb_array_length(p_options) > 9
     or (p_full_len is not null and p_full_len not between 0 and 10000000) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_o in select * from jsonb_array_elements(p_options) loop
    if jsonb_typeof(v_o) is distinct from 'object' or jsonb_typeof(v_o->'n') is distinct from 'number' or (v_o->>'n') !~ '^[1-9]$'
       or jsonb_typeof(v_o->'label') is distinct from 'string' or char_length(btrim(v_o->>'label')) = 0 then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_opts := v_opts || jsonb_build_array(jsonb_build_object('n', (v_o->>'n')::int, 'label', left(regexp_replace(v_o->>'label', '[[:cntrl:]]', ' ', 'g'), 200)));
  end loop;
  if p_options_full is not null then
    if jsonb_typeof(p_options_full) <> 'array' or jsonb_array_length(p_options_full) = 0 or jsonb_array_length(p_options_full) > 9 then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_full := '[]'::jsonb;
    for v_o in select * from jsonb_array_elements(p_options_full) loop
      if jsonb_typeof(v_o) is distinct from 'object' or jsonb_typeof(v_o->'n') is distinct from 'number' or (v_o->>'n') !~ '^[1-9]$'
         or jsonb_typeof(v_o->'label') is distinct from 'string' or char_length(btrim(v_o->>'label')) = 0
         or (v_o->>'n')::int = any (v_seen) then
        return jsonb_build_object('error', 'bad_request');
      end if;
      v_seen := v_seen || (v_o->>'n')::int;
      -- 不認得的種類當「不再詢問」（手機要按住）：失敗時往安全那邊倒
      v_kind := case when v_o->>'kind' in ('allow_once', 'allow_always', 'deny', 'other') then v_o->>'kind' else 'allow_always' end;
      v_full := v_full || jsonb_build_array(jsonb_build_object('n', (v_o->>'n')::int, 'label', left(regexp_replace(v_o->>'label', '[[:cntrl:]]', ' ', 'g'), 200), 'kind', v_kind));
    end loop;
    -- 舊手機用的選項，編號要是完整選項的子集（兩份都是畫面上的數字鍵）
    if exists (select 1 from jsonb_array_elements(v_opts) o where not ((o->>'n')::int = any (v_seen))) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    -- 危險代碼：白名單以外的丟掉並標 uncertain；格式不對也當看不出全貌（照常收下，手機多一層小心）
    if p_risk is not null and jsonb_typeof(p_risk) = 'object' then
      v_uncertain := coalesce(jsonb_typeof(p_risk->'uncertain') = 'boolean' and (p_risk->>'uncertain')::boolean, false);
      if jsonb_typeof(p_risk->'codes') = 'array' then
        for v_c in select * from jsonb_array_elements(p_risk->'codes') loop
          if jsonb_typeof(v_c) = 'string' and (v_c #>> '{}') = any (c_known) then
            if not v_codes @> jsonb_build_array(v_c #>> '{}') and jsonb_array_length(v_codes) < 8 then
              v_codes := v_codes || jsonb_build_array(v_c #>> '{}');
            end if;
          else
            v_uncertain := true;
          end if;
        end loop;
      elsif p_risk ? 'codes' then
        v_uncertain := true;
      end if;
    else
      v_uncertain := true;
    end if;
    v_risk := jsonb_build_object('codes', v_codes, 'uncertain', v_uncertain);
  end if;
  perform public.asn_relay_perm_req_expire();
  if exists (select 1 from relay.perm_requests where node = p_node and window_name = p_window_name and status in ('pending', 'decided', 'taken')) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.perm_requests where node = p_node and created_at > now() - interval '1 hour') >= 60 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.perm_requests (tenant_id, node, window_name, prompt_text, complete, options, body_hash, options_full, risk, full_len)
    values (v_t, p_node, p_window_name, p_prompt_text, coalesce(p_complete, false), v_opts, p_hash, v_full, v_risk, case when v_full is null then null else p_full_len end)
    returning id, expires_at into v_id, v_exp;
  -- 敲本人其他設備的門鈴（手機開著就馬上跳；門鈴沒有內容）
  select coalesce(jsonb_agg(n.bell_topic), '[]'::jsonb) into v_topics
    from relay.nodes n where n.owner_user = v_owner and n.status = 'active' and n.id <> p_node and n.bell_topic is not null and coalesce(n.kind, '') <> 'web';
  return jsonb_build_object('id', v_id, 'expires_at', v_exp, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer) to service_role;

-- asn_relay_perm_req_list（原定義：20261114100000_perm_requests_full_options.sql）
create or replace function public.asn_relay_perm_req_list(p_actor text, p_signed_user uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
  v_recent jsonb;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_perm_req_expire();
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'node', r.node, 'window_name', r.window_name, 'prompt_text', r.prompt_text, 'complete', r.complete,
      'options', r.options, 'body_hash', r.body_hash, 'expires_at', r.expires_at,
      'options_full', r.options_full, 'risk', r.risk, 'full_len', r.full_len) order by r.created_at), '[]'::jsonb)
    into v_out
    from relay.perm_requests r
    where r.status = 'pending' and r.expires_at > now() and public.asn_user_owns_node(p_signed_user, r.node);
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'detail', r.detail)), '[]'::jsonb)
    into v_recent
    from relay.perm_requests r
    where r.decided_by = p_signed_user and r.decided_at > now() - interval '5 minutes';
  return jsonb_build_object('requests', v_out, 'recent', v_recent);
end;
$function$;
revoke all on function public.asn_relay_perm_req_list(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_list(text, uuid) to service_role;

-- asn_relay_perm_req_take（原定義：20261105130000_perm_requests.sql）
create or replace function public.asn_relay_perm_req_take(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_ok jsonb;
  v_closed jsonb;
begin
  perform public.asn_relay_perm_req_expire();
  with t as (
    update relay.perm_requests set status = 'taken' where node = p_node and status = 'decided' and expires_at > now()
      returning id, window_name, choice_n, body_hash, created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'window_name', t.window_name, 'choice_n', t.choice_n, 'body_hash', t.body_hash) order by t.created_at), '[]'::jsonb)
    into v_ok from t;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status)), '[]'::jsonb)
    into v_closed from relay.perm_requests c
    where c.node = p_node and c.status = 'expired' and c.created_at > now() - interval '30 minutes';
  return jsonb_build_object('requests', v_ok, 'closed', v_closed);
end;
$function$;
revoke all on function public.asn_relay_perm_req_take(text) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_take(text) to service_role;

drop function if exists public.asn_relay_waiting_notice(text, text, text, text, text, text);
-- asn_relay_waiting_notice（原定義：20261130200000_waiting_notice_partner_down.sql）
create or replace function public.asn_relay_waiting_notice(p_node text, p_window text, p_kind text, p_detail text default null, p_tool text default null)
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
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_window := left(btrim(regexp_replace(coalesce(p_window, ''), '[[:cntrl:]]', '', 'g')), 60);
  v_what := case p_kind when 'permission' then '在等你確認（權限' || case when p_tool ~ '^[A-Za-z0-9_.:-]{1,80}$' then '：' || p_tool else '' end || '）' when 'input' then '在等你回答' when 'other' then '在等你處理' when 'login' then 'Claude 登入過期，要重新登入' when 'forward_stuck' then '收發室轉交連續被擋' when 'forward_stuck_manual' then '收發室轉交連續被擋' when 'stuck_prompt' then '卡在確認框超過 5 分鐘' when 'handoff_wait' then '換班接手在等' when 'partner_down' then '不在了' end;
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
    else
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：夥伴「' || v_window || '」' || v_what || E'\n' || '已經等超過 2 分鐘。';
    end if;
    if p_kind = 'input' and btrim(coalesce(p_detail, '')) <> '' then
      v_body := v_body || E'\n' || left(btrim(regexp_replace(p_detail, '[[:cntrl:]]', ' ', 'g')), 600);
    end if;
    -- 登入過期、轉交被擋各用自己的種類：名額（每節點每小時 6 封）與等待確認的 6 封分開算；卡在確認框、換班等待、夥伴不在了沿用等待確認那一桶
    v_res := public.asn_relay_send_notice(p_node, case when p_kind = 'login' then 'waiting_login' when p_kind in ('forward_stuck', 'forward_stuck_manual') then 'forward_stuck' else 'waiting' end, v_body, 6, interval '1 hour');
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
revoke all on function public.asn_relay_waiting_notice(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_waiting_notice(text, text, text, text, text) to service_role;

drop function if exists public.asn_relay_compact_notice(text, text, integer, text, text, integer, text);
-- asn_relay_compact_notice（原定義：20261124100000_unnamed_device_label.sql）
create or replace function public.asn_relay_compact_notice(p_node text, p_window text, p_count integer, p_kind text, p_reason text, p_pct integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_win text;
  v_dev text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_how text;
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_win := left(btrim(regexp_replace(coalesce(p_window, ''), '[[:cntrl:]]', '', 'g')), 40);
  if v_win = ''
     or p_count is null or p_count < 1 or p_count > 100
     or p_kind is null or p_kind not in ('auto', 'remind_quota', 'remind_unknown', 'remind_off', 'remind_failed')
     or (p_pct is not null and (p_pct < 0 or p_pct > 100))
     or (p_kind = 'remind_quota' and (p_reason is null or p_reason not in ('5 小時', '每週')))
     or (p_kind <> 'remind_quota' and p_reason is not null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_dev := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('compact_notice:' || p_node));
    v_how := '到 設定 → 設備 → ' || v_dev || ' → 工作管理員，按「交接」。';
    v_body := v_dev || '：' || v_win || ' 壓縮 ' || p_count || ' 次，' || case when p_kind = 'auto' then '已自動交接' else '請交接' end || E'\n'
      || case p_kind
           when 'auto'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度還夠，已經交給新視窗接手。' || E'\n'
                  || '做了這些：查額度' || case when p_pct is not null then '（5 小時剩 ' || p_pct || '%）' else '' end || '、寫交接檔、開新視窗、關掉舊視窗。' || E'\n'
                  || '新視窗的名字還是「' || v_win || '」，壓縮次數從 0 次算起。' || E'\n'
                  || '不想自動交接：設定 → 視窗與系統匣，取消勾選「壓縮 ' || p_count || ' 次自動交接」。'
           when 'remind_quota'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度不夠（' || p_reason || case when p_pct is not null then '剩 ' || p_pct || '%' else '' end || '），沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || '額度恢復後，' || v_how
           when 'remind_unknown'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，讀不到額度，沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || v_how
           when 'remind_off'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次。你在設定裡取消了自動交接，所以只提醒。' || E'\n'
                  || v_how
           else
                  '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，自動交接沒成功，沒有動那個視窗，所以只提醒。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || v_how
         end;
    v_res := public.asn_relay_send_notice(p_node, 'compact', v_body, 6, interval '1 hour');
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
revoke all on function public.asn_relay_compact_notice(text, text, integer, text, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_compact_notice(text, text, integer, text, text, integer) to service_role;

drop function if exists public.asn_relay_set_partner_avatar(text, text, text, text);
-- asn_relay_set_partner_avatar（原定義：20261028220000_partner_avatar.sql）
create or replace function public.asn_relay_set_partner_avatar(p_node text, p_agent text, p_avatar text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_pid text;
  v_n int;
  v_at timestamptz;
begin
  if p_node is null or p_node = '' or p_agent is null or p_agent = '' or char_length(p_agent) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_avatar is not null and (
    char_length(p_avatar) > 48000
    or p_avatar !~ '^data:image/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$'
  ) then
    return jsonb_build_object('error', 'bad_avatar');
  end if;
  select p.partner_id into v_pid
    from relay.partners p join relay.nodes n on n.id = p.node
    where p.node = p_node and p.current_name = p_agent and n.status = 'active'
    for update of p;
  if v_pid is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  delete from relay.partner_avatar_sets where partner_id = v_pid and at < now() - interval '1 day';
  select count(*) into v_n from relay.partner_avatar_sets where partner_id = v_pid and at > now() - interval '1 hour';
  if v_n >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.partner_avatar_sets (partner_id) values (v_pid);
  update relay.partners set avatar = p_avatar, avatar_updated_at = case when p_avatar is null then null else now() end
    where partner_id = v_pid
    returning avatar_updated_at into v_at;
  return jsonb_build_object('ok', true, 'partner_id', v_pid, 'avatar_updated_at', v_at);
end;
$function$;
revoke all on function public.asn_relay_set_partner_avatar(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_set_partner_avatar(text, text, text) to service_role;

drop function if exists relay.partner_name_on(text, text);

commit;
