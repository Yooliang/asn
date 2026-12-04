-- #2705 壓縮自動交接的通知：講設定的次數、失敗分兩種、失敗原因寫白話。
-- 背景：「視窗壓縮 N 次自動交接」失敗一次後，視窗一路壓縮到 14、16 次也沒人再叫它交接；失敗信寫「取消勾選「壓縮 16 次自動交接」」，
-- 那個數字是實際壓縮的次數，設定裡根本沒有這個選項（設定的是 N）。失敗信還寫「做了這些：只寄這封信，沒有動那個視窗」，這句不是真的
-- （電腦端已經請舊視窗寫交接檔、等了最久 3 小時）。
--  1. asn_relay_compact_notice 多一個參數 p_n（設定的次數；可空；不是空的就夾在 2～10）：成功信教人取消勾選時寫設定的次數，
--     實際壓縮次數留在前一句（「已壓縮 16 次」）。沒帶（舊版電腦）就不寫數字，寫「壓縮 N 次自動交接」。
--  2. 兩種新種類：remind_failed_retry（第 1 次沒成功，之後視窗閒下來、又壓縮過會再試）、remind_failed_again（第 3 次還沒成功，告訴本人我會繼續試，
--     想現在交接可以按「交接」）。自動交接沒有次數上限：失敗後只要又多壓縮、隔夠久、視窗閒置就再試，所以沒有「不再自動試」這一種信。
--     第 2 次與第 4 次起沒成功電腦端不寄信。remind_failed_again 文字裡的「3 次」寫死在這裡，電腦端 AGAIN_NOTICE_AT（app/src-tauri/src/bridge/compact.rs）改了這裡也要一起改。
--     舊種類 remind_failed 保留給舊版電腦：文字多了白話原因，拿掉那句不真實的「做了這些」。
--  3. 三種失敗信的說明行不加「（收發室）」開頭：寄給本人的通知本文原本就沒有那個前綴（同一種 compact 通知的其他種類也沒有），
--     開發紀律 4-1 第 3 條的前綴規則只管寄給夥伴視窗或群組的訊息。其餘種類的文字一個字都不變。
-- 舊版電腦不帶 p_n：呼叫方式不變（具名參數，p_n 有預設值）。先刪舊簽章再建新的，不留兩個同名函式（否則舊呼叫分不出要叫哪一支）。
-- 通知等級 A（要你動手）、範圍＝本人自己的各台設備、位置照畫面規範 4B-2；仍走 compact 這一種通知，每節點每小時 6 封的名額不變。
-- 結構不動：沒有改表、沒有轉換或刪除資料。security definer、search_path、權限照原函式。
-- 部署順序：先本 migration、再 Edge（relay：允許並轉送 n）、最後電腦端（橋）。
-- 回復：supabase/rollback/20261204130000_compact_notice_n_down.sql（換回上一版：七個參數、種類只有五種；新版電腦寄的 remind_failed_retry／again 會被擋，要先退回舊橋）
begin;

-- asn_relay_compact_notice（原定義：20261130740000_term_perm_notice_partner_id.sql）
drop function if exists public.asn_relay_compact_notice(text, text, integer, text, text, integer, text);
create or replace function public.asn_relay_compact_notice(p_node text, p_window text, p_count integer, p_kind text, p_reason text, p_pct integer, p_partner_id text default null, p_n integer default null)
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
  v_name text := p_window; -- 夥伴名；帶了夥伴編號就換成那位夥伴目前的名字，呼叫端給的名字不看
  v_n text := case when p_n is null then 'N' else least(10, greatest(2, p_n))::text end; -- 設定的次數（2～10）；沒帶就不寫數字
  v_why text := '舊視窗可能一直在忙，交接檔等了最久 3 小時還沒寫完';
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
  v_win := left(btrim(regexp_replace(coalesce(v_name, ''), '[[:cntrl:]]', '', 'g')), 40);
  if v_win = ''
     or p_count is null or p_count < 1 or p_count > 100
     or p_kind is null or p_kind not in ('auto', 'remind_quota', 'remind_unknown', 'remind_off', 'remind_failed', 'remind_failed_retry', 'remind_failed_again')
     or (p_pct is not null and (p_pct < 0 or p_pct > 100))
     or (p_kind = 'remind_quota' and (p_reason is null or p_reason not in ('5 小時', '每週')))
     or (p_kind <> 'remind_quota' and p_reason is not null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_dev := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('compact_notice:' || p_node));
    v_how := '到 設定 → 設備 → ' || v_dev || ' → 工作管理員，按「交接」。';
    v_body := v_dev || '：' || v_win || ' 壓縮 ' || p_count || ' 次，'
      || case p_kind when 'auto' then '已自動交接' when 'remind_failed_retry' then '自動交接沒成功' when 'remind_failed_again' then '自動交接還沒成功' else '請交接' end || E'\n'
      || case p_kind
           when 'auto'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度還夠，已經交給新視窗接手。' || E'\n'
                  || '做了這些：查額度' || case when p_pct is not null then '（5 小時剩 ' || p_pct || '%）' else '' end || '、寫交接檔、開新視窗、關掉舊視窗。' || E'\n'
                  || '新視窗的名字還是「' || v_win || '」，壓縮次數從 0 次算起。' || E'\n'
                  || '不想自動交接：設定 → 視窗與系統匣，取消勾選「壓縮 ' || v_n || ' 次自動交接」。'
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
           when 'remind_failed_retry'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，這次自動交接沒成功：' || v_why || '。' || E'\n'
                  || '之後它閒下來、又壓縮過，我會再試。' || E'\n'
                  || '想現在就交接：' || v_how
           when 'remind_failed_again'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，自動交接已經試了 3 次都沒成功，我會繼續試（它閒下來、又壓縮過就會再試）。' || E'\n'
                  || '想現在就交接：' || v_how
           else
                  '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，這次自動交接沒成功：' || v_why || '，所以只提醒。' || E'\n'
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
revoke all on function public.asn_relay_compact_notice(text, text, integer, text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_compact_notice(text, text, integer, text, text, integer, text, integer) to service_role;

commit;
