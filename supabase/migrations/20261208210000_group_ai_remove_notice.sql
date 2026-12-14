-- #2875 群組移出夥伴要留一句系統訊息，和「帶進了群組」對稱。
-- 改一支函式 asn_relay_group_ai_remove（上一版：20261023170200_groups_p1a_actions.sql，只標記離開、沒寫訊息、沒回傳鈴）。
-- 多做兩件：移出成功時寫一則系統訊息；回傳 bell_topics（Edge 的群組共用流程按完鈴就拿掉這個欄位，用戶端看到的回應不變）。
-- 鈴在移出前取：移出後那台電腦可能已經沒有任何成員，它的畫面也要知道。
-- 簽章、屬性、權限、錯誤代碼不變；不改資料表、不動既有資料。Edge 不用改，部署沒有順序要求。
-- 回復：supabase/rollback/20261208210000_group_ai_remove_notice_down.sql
begin;

create or replace function public.asn_relay_group_ai_remove(p_user uuid, p_node text, p_room text, p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  v_bells text[];
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  v_bells := relay.room_bells(p_room);
  update relay.room_members m set left_at = now()
    where m.room_id = p_room and m.member = p_key and m.left_at is null and m.member !~ '^~'
      and relay.member_tenant(m.member, null) is not distinct from relay.user_tenant(p_user);
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 把夥伴 ' || relay.room_display_name(p_room, p_key) || ' 移出了群組。');
  return jsonb_build_object('ok', true, 'bell_topics', to_jsonb(v_bells));
end;
$function$;

revoke all on function public.asn_relay_group_ai_remove(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_ai_remove(uuid, text, text, text) to service_role;

commit;
