-- 系統告警登記表加第 12 種 patrol_failed（#2448）：自動發佈的巡檢（--check-alive）自己丟未預期的例外時，
-- 巡檢寫 patrol-failed 告警進 alert.json，電腦版代寄時轉成這個代碼；沒登記的話後台回 unknown_code、群組看不到。
-- 只換 relay.alert_sentence 的登記表（原 11 句逐字不變，尾巴加一句），不動 asn_relay_system_alert 本身。
-- 部署順序：本 migration 先上，之後才有用戶端（電腦版對照表含 patrol-failed）呼叫；提早上不會壞舊版。
-- 回復：supabase/rollback/20261218010000_patrol_failed_alert_down.sql（換回 11 句版登記表）。
begin;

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
    when 'patrol_failed' then '自動發佈的巡檢出錯了，常駐程式沒人看著'
  end;
$function$;
revoke all on function relay.alert_sentence(text) from public, anon, authenticated;

commit;
