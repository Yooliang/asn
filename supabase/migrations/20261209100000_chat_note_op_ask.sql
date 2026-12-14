-- #3163 對話系統小字多兩類：遠端操作失敗、詢問框的允許／拒絕（接 20261208233000_chat_note.sql 的同一支出口）。
--  1. relay.chat_note_text 多收代碼：ask_*（三種）、op_failed、fail_*。清單就是白名單：後台只存這裡寫得出來的句子，
--     呼叫端沒有任何地方可以帶文字進來。畫面那一份是 app/ui/lib/chat/chat-note.mjs，兩邊逐字相同。
--  2. asn_relay_chat_note：簽名與權限不變。ask_* 的句子不接夥伴名字；寄出時回傳多帶那則的編號 id
--     （原因認不得時，下令的畫面用它認出同一則）。每小時的則數上限分兩份算（換班結果、其餘）。其餘和上一版相同。
-- 只重定義兩支函式，不改、不刪任何資料列。舊的 relay 函式與電腦端照常可用。
-- 部署順序：先本 migration、再 relay 函式、最後發 App。
-- 回復：supabase/rollback/20261209100000_chat_note_op_ask_down.sql
begin;

create or replace function relay.chat_note_text(p_code text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case p_code
    when 'handover_ok' then ' 已換班，新視窗接手了。'
    when 'handover_noshow' then ' 換班未完成：舊視窗已關閉，新視窗沒有出現。'
    when 'handover_kept' then ' 沒有換班，舊視窗還在。'
    when 'ask_allowed' then '已同意'
    when 'ask_allowed_always' then '已同意，之後不再詢問'
    when 'ask_denied' then '已拒絕'
    when 'op_failed' then '：沒有成功'
    when 'fail_consent' then '：沒有成功：這台電腦沒有開啟「允許我的其他設備替這台開新視窗」，再按一次就會重試'
    when 'fail_protected' then '：沒有成功：ASN 通知與 ASN 自己的視窗不能操作，再按一次就會重試'
    when 'fail_unsupported' then '：沒有成功：這類夥伴不支援這個操作，再按一次就會重試'
    when 'fail_no_window' then '：沒有成功：找不到這位夥伴的視窗，可能已經關閉了。如果它還在，稍後再操作一次。'
    when 'fail_unknown_partner' then '：沒有成功：ASN 找不到這位夥伴，可能已經關閉了。如果它還在，稍後再操作一次。'
    when 'fail_no_partner_id' then '：沒有成功：找不到這個操作要對哪一位夥伴做，沒辦法執行。請回到夥伴頁，從那位夥伴身上重新操作一次；還是不行請告訴管理者。'
    when 'fail_many_windows' then '：沒有成功：這位夥伴對到不只一個視窗，無法確定是哪一個，請先在電腦上處理，再按一次就會重試'
    when 'fail_pi_gone' then '：沒有成功：找不到這個 pi 視窗（可能已經關了），再按一次就會重試'
    when 'fail_no_worker' then '：沒有成功：找不到這個工作者，再按一次就會重試'
    when 'fail_not_paired' then '：沒有成功：這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理'
    when 'fail_partner_gone' then '：沒有成功：這位夥伴的視窗目前沒有開著，再按一次就會重試'
    when 'fail_list_busy' then '：沒有成功：這台電腦還在整理夥伴名單，請稍後再試，再按一次就會重試'
    when 'fail_asn_old' then '：沒有成功：這台電腦的 ASN 版本比較舊，請先更新再喚醒'
    when 'fail_busy' then '：沒有成功：這個視窗正在處理上一個操作，請稍後再試，再按一次就會重試'
    when 'fail_window_changed' then '：沒有成功：這個視窗在等待期間換了，請重新操作，再按一次就會重試'
    when 'fail_same_name' then '：沒有成功：新名字和目前的一樣，再按一次就會重試'
    when 'fail_same_name_now' then '：沒有成功：新名字和現在的一樣，再按一次就會重試'
    when 'fail_name_taken' then '：沒有成功：這台電腦已經有同名的視窗，換個名字，再按一次就會重試'
    when 'fail_name_rule' then '：沒有成功：新名字不合規則，再按一次就會重試'
    when 'fail_bad_model' then '：沒有成功：模型名稱不合法，再按一次就會重試'
    when 'fail_no_record' then '：沒有成功：找不到原本的對話紀錄，只能開新的夥伴'
    when 'fail_no_session' then '：沒有成功：這位夥伴沒有可接回的對話，只能開新的夥伴，再按一次就會重試'
    when 'fail_session_owned' then '：沒有成功：這位夥伴的對話在這台電腦上屬於另一位夥伴，不能接回，請改開一位新夥伴'
    when 'fail_online' then '：沒有成功：這位夥伴已經在線上，再按一次就會重試'
    when 'fail_folder_gone' then '：沒有成功：原本的工作資料夾已經不存在了，再按一次就會重試'
    when 'fail_folder_blocked' then '：沒有成功：原本的工作資料夾不在這台電腦允許的清單內，不能從遠端喚醒，再按一次就會重試'
    when 'fail_no_pi' then '：沒有成功：這台電腦的啟動設定裡沒有 pi，無法喚醒，再按一次就會重試'
    when 'fail_unseen' then '：沒有成功：暫時讀不到這段對話有沒有開著，沒有開新視窗（持續如此請到那台電腦檢查），再按一次就會重試'
    when 'fail_pi_never_talked' then '：沒有成功：這段對話還沒講過話，pi 沒有留下紀錄檔（pi 要等第一句話才會存檔），沒有東西可以接回；請開新的夥伴，再按一次就會重試'
  end;
$function$;
revoke all on function relay.chat_note_text(text) from public, anon, authenticated;

create or replace function public.asn_relay_chat_note(p_node text, p_partner_id text, p_code text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_name text;
  v_text text := relay.chat_note_text(p_code);
  v_res jsonb;
  v_id uuid;
begin
  if p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' or v_text is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_name := relay.partner_name_on(p_node, p_partner_id);
  if v_name is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtext('chat_note:' || p_node));
  -- 每台每小時 20 則，分兩份各算各的：換班結果（handover_*）一份，其餘（操作失敗、允許／拒絕）一份。
  if (select count(distinct coalesce(fanout_id, id)) from relay.messages
        where from_node = p_node and kind like 'sys:%' and (kind like 'sys:handover%') = (p_code like 'handover%')
          and created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_res := public.asn_relay_send(p_node, v_name, public.asn_person_alias(v_owner), null, case when left(p_code, 4) = 'ask_' then v_text else v_name || v_text end, null, false, null, false);
  v_id := nullif(v_res ->> 'id', '')::uuid;
  if v_id is null then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  update relay.messages set kind = 'sys:' || p_code, from_partner_id = p_partner_id,
      -- 沒有在線 ASN（fanout=0）時，回傳編號那一列是寄給本人代號、掛在電腦節點上的：沒有人會收它，寫入時就標已收。
      -- 同一次另外留給手機、網頁的列照舊未收。
      acked_at = case when id = v_id and v_res ->> 'fanout' = '0' then now() else acked_at end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb));
end;
$function$;
revoke all on function public.asn_relay_chat_note(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_chat_note(text, text, text) to service_role;

commit;
