-- #2449：節點能往「自己擁有者的群組」寫一則系統告警（群組裡灰色置中的一行）。
-- 做法：沿用既有的系統訊息（relay.group_system_msg，from_kind='system'），room_messages 多一個可空欄位 sys_topic（值 'alert:<種類代碼>'）。
--   from_kind 的值不動、check 不動；舊用戶端看到的是一般系統訊息，多出來的欄位它們用不到。
-- 新函式 public.asn_relay_system_alert(p_node, p_room, p_code, p_signal, p_program, p_detail)，只授權 service_role：
--   1. 節點：金鑰驗過的節點（Edge 帶 me.id）、節點與租戶的擁有者是同一人（asn_user_owns_node）、而且是電腦端節點：
--      relay.nodes 的 platform 是 linux／windows／macos、kind 不是 phone、machine 不是「雲端代理」；欄位一律讀節點表，不看呼叫端給的值，讀不出來（platform 為空）一律 forbidden。
--   2. 群組：relay.room_host(群組) 等於節點擁有者；該節點有視窗是有效成員，或擁有者本人（~u:帳號、舊群組的 ~owner）是有效成員。
--      上面任一項不成立一律回 forbidden。只寫群組，不收附件、回信串、點名。
--   3. 句子由登記表決定：呼叫端只給種類代碼、訊號、程式、一個短細節；句子是 relay.alert_sentence 裡登記的那一句，沒登記的代碼回 unknown_code。
--      前綴「〔系統告警〕設備名：」由本函式寫進內文；設備名取節點表的名字，最多 40 字。「程式：」只留檔名（取最後一個 / 或 \ 之後）。
--      「時間：」是本函式寫入時的後台時刻（台北時間，到分鐘），不收呼叫端的時間。
--      設備名、程式、訊號、細節先過 relay.alert_clean：
--      控制字元（含換行、tab）、雙向文字控制字元（U+202A–202E、U+2066–2069，另含 U+200E、U+200F、U+061C）、零寬字元（U+200B–200D、U+2060、U+FEFF）、行分隔字元與〔〕換成空白，連續空白併成一個，依欄位長度截斷。
--      組好的內文超過 500 字回 bad_body。
--   4. 限流（自己數 sys_topic 有值的列，不沿用發言的計數）：每節點每小時 12 則（rate_limited）、每群組每小時 30 則（room_rate_limited）；advisory lock 串行。
-- 這則訊息沿用系統訊息的既有行為：不叫醒 AI、不算已讀人數、不算未讀（asn_relay_group_list 排除 system），不推播。
-- security definer 函式碰到的資料表：relay.nodes、relay.rooms、relay.room_members、relay.tenants（經既有輔助函式）；寫入 relay.room_messages。
-- 部署順序：本 migration → relay（Edge Function，新動作 system_alert）→ 之後才有用戶端呼叫。提早上任何一步都不會壞舊版。
-- 回復：supabase/sql/rollback/20261129200000_system_alert_down.sql（砍新函式、輔助函式、索引與欄位；全是新增的東西，沒有舊定義要換回；已寫的告警訊息留著，變成一般系統訊息）。
begin;

alter table relay.room_messages add column if not exists sys_topic text;
alter table relay.room_messages drop constraint if exists room_messages_sys_topic_check;
alter table relay.room_messages add constraint room_messages_sys_topic_check
  check (sys_topic is null or (sys_topic ~ '^alert:[a-z_]{1,30}$' and from_kind = 'system')) not valid;
create index if not exists room_messages_alert_node_idx on relay.room_messages (from_member, at) where sys_topic is not null;
create index if not exists room_messages_alert_room_idx on relay.room_messages (room_id, at) where sys_topic is not null;

commit;

-- 單獨一個交易驗證舊資料（舊列 sys_topic 都是 null，必定通過）
alter table relay.room_messages validate constraint room_messages_sys_topic_check;

begin;

-- 外部文字清理：危險字元換空白、空白併成一個、去頭尾、依長度截斷；清完是空的回 null
create or replace function relay.alert_clean(p_text text, p_max integer)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select nullif(btrim(left(btrim(regexp_replace(regexp_replace(coalesce(p_text, ''),
    E'[\\u0001-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u200b-\\u200d\\u2060\\ufeff\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069〔〕]', ' ', 'g'),
    E'\\s+', ' ', 'g')), p_max)), '');
$function$;
revoke all on function relay.alert_clean(text, integer) from public, anon, authenticated;

-- 告警種類登記：種類代碼 → 那一句。沒登記回 null。要加種類就在這裡加一列，並同一張 PR 登記到 docs/通知種類.md 表三
create or replace function relay.alert_sentence(p_code text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case p_code
    when 'post_failed' then '自動發佈沒能把結果貼到群組'
    when 'already_running' then '自動發佈已有另一份在執行，這一輪沒有跑'
    when 'bad_state' then '自動發佈的狀態檔讀不出來，需要人處理'
    when 'gh_failed' then '自動發佈呼叫 GitHub 失敗'
    when 'prep_failed' then '自動發佈的發版前準備失敗'
    when 'pending_bad' then '自動發佈的待處理記錄讀不出來，需要人處理'
    when 'pending_write_failed' then '自動發佈寫不進待處理記錄'
    when 'daemon_stopped' then '自動發佈的常駐程式停了'
    when 'daemon_dead' then '自動發佈的常駐程式沒有心跳，已視為停止運作'
    when 'daemon_start_failed' then '自動發佈的常駐程式啟動不了'
    when 'daemon_startup_failed' then '自動發佈的常駐程式啟動後沒有正常運作'
  end;
$function$;
revoke all on function relay.alert_sentence(text) from public, anon, authenticated;

create or replace function public.asn_relay_system_alert(
  p_node text, p_room text, p_code text,
  p_signal text default null, p_program text default null, p_detail text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  c_prefix constant text := '〔系統告警〕';
  c_body_max constant integer := 500;
  c_node_limit constant integer := 12;
  c_room_limit constant integer := 30;
  v_owner uuid;
  v_kind text;
  v_name text;
  v_platform text;
  v_machine text;
  v_sentence text;
  v_label text;
  v_parts text[] := array[]::text[];
  v_x text;
  v_body text;
  v_n integer;
  v_seq bigint;
begin
  select owner_user, kind, platform, machine, name into v_owner, v_kind, v_platform, v_machine, v_name
    from relay.nodes where id = p_node and status = 'active';
  if not found or v_owner is null or not public.asn_user_owns_node(v_owner, p_node)
     or v_platform is null or v_platform not in ('linux', 'windows', 'macos') or coalesce(v_kind, '') = 'phone' or coalesce(v_machine, '') = '雲端代理'
     or p_room is null or relay.room_host(p_room) is distinct from v_owner then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (
       select 1 from relay.room_members rm join relay.rooms r on r.id = rm.room_id
       where rm.room_id = p_room and rm.left_at is null and r.archived_at is null
         and (rm.member = p_node or left(rm.member, char_length(p_node) + 1) = p_node || '~'))
     and relay.room_human_member(p_room, v_owner) is null then
    return jsonb_build_object('error', 'forbidden');
  end if;

  v_sentence := relay.alert_sentence(p_code);
  if v_sentence is null then
    return jsonb_build_object('error', 'unknown_code');
  end if;
  v_label := coalesce(relay.alert_clean(v_name, 40), relay.alert_clean(relay.device_label(p_node), 40), '未命名設備');
  -- 程式只留檔名：取最後一個 / 或 \ 之後
  v_x := relay.alert_clean(regexp_replace(coalesce(p_program, ''), E'^.*[/\\\\]', ''), 150);
  if v_x is not null then v_parts := v_parts || ('程式：' || v_x); end if;
  v_x := relay.alert_clean(p_signal, 60);
  if v_x is not null then v_parts := v_parts || ('訊號：' || v_x); end if;
  -- 時間是後台寫入的時刻（台北時間，到分鐘），不收呼叫端給的時間
  v_parts := v_parts || ('時間：' || to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'));
  v_x := relay.alert_clean(p_detail, 200);
  if v_x is not null then v_parts := v_parts || ('細節：' || v_x); end if;
  v_body := c_prefix || v_label || '：' || v_sentence
            || case when cardinality(v_parts) > 0 then '（' || array_to_string(v_parts, '；') || '）' else '' end;
  if char_length(v_body) > c_body_max then
    return jsonb_build_object('error', 'bad_body');
  end if;

  perform pg_advisory_xact_lock(hashtext('sys_alert:node:' || p_node));
  select count(*) into v_n from relay.room_messages
    where from_member = p_node and sys_topic is not null and at > now() - interval '1 hour';
  if v_n >= c_node_limit then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  perform pg_advisory_xact_lock(hashtext('sys_alert:room:' || p_room));
  select count(*) into v_n from relay.room_messages
    where room_id = p_room and sys_topic is not null and at > now() - interval '1 hour';
  if v_n >= c_room_limit then
    return jsonb_build_object('error', 'room_rate_limited');
  end if;

  v_seq := relay.group_system_msg(p_room, p_node, v_body);
  update relay.room_messages set sys_topic = 'alert:' || p_code where room_id = p_room and seq = v_seq;
  return jsonb_build_object('ok', true, 'seq', v_seq, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;
revoke all on function public.asn_relay_system_alert(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_system_alert(text, text, text, text, text, text) to service_role;

commit;
