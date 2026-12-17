-- 回復 20261218010000_patrol_failed_alert：alert_sentence 換回 11 句版（拿掉 patrol_failed）。
-- 已寫進群組的 patrol_failed 告警訊息留著，變成一般系統訊息。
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
  end;
$function$;
revoke all on function relay.alert_sentence(text) from public, anon, authenticated;

commit;
