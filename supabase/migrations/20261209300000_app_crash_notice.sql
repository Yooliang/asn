-- 電腦版 ASN 意外關閉後重新開啟：通知本人（Yooliang/asn#3220，追蹤 #3217 的後台一半）。
-- 電腦版啟動時發現上次不是正常結束，等 ASN 重新啟動後呼叫一次，這個通知讓本人知道「夥伴曾經整批離線」，不用自己發現。
-- 新函式 asn_relay_app_crash_notice(p_node)：通知節點擁有者；同一台每小時最多 2 則（第一次一定要知道、連續兩次也值得知道，更多多半是反覆當機，不洗版），由 asn_relay_send_notice 限流。
-- 通知種類 app_crash（前端分類「卡住」），內文固定，沒有任何參數可以帶文字進來。
-- security definer、search_path 空、只授權 service_role；只讀 relay.nodes、經 asn_relay_send_notice 寄信（寫法同 asn_relay_outbox_bad_notice）。
-- 沒有擁有者的節點不寄（回 skipped）；找不到或已停用的節點回 forbidden。
-- 依賴：20261111100000_notice_center.sql（asn_relay_send_notice，最新定義在 20261119200000_web_sessions.sql，簽名不變）。
-- 部署順序：本 migration → relay（Edge 新增 app_crash_notice）→ 新版 ASN。
--   提早上任何一步都不會壞：舊 Edge 回 404、舊資料庫回 500，電腦版只記 log、不重試；舊版電腦版不會呼叫它。
-- 不新增資料表、不改任何既有函式；網頁不收的清單（relay.web_denied_notice）不動，和 outbox_bad 一樣網頁版收得到。
-- 回復：supabase/rollback/20261209300000_app_crash_notice_down.sql（drop 新函式；不刪任何資料）。
begin;

create or replace function public.asn_relay_app_crash_notice(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := '這台電腦上的 ASN 剛才意外關閉，現在已重新開啟。關閉期間夥伴會顯示離線，請到名單確認它們都回來了。';
    v_res := public.asn_relay_send_notice(p_node, 'app_crash', v_body, 2, interval '1 hour');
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
revoke all on function public.asn_relay_app_crash_notice(text) from public, anon, authenticated;
grant execute on function public.asn_relay_app_crash_notice(text) to service_role;

commit;
