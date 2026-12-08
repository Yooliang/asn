-- 回復 20261208210000_group_ai_remove_notice.sql：移出函式換回上一版（20261023170200_groups_p1a_actions.sql 原文）。
-- 只換函式，沒有資料要還原（已經寫出的系統訊息照舊留在群組裡）。
begin;

create or replace function public.asn_relay_group_ai_remove(p_user uuid, p_node text, p_room text, p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare v_hk text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  update relay.room_members m set left_at = now()
    where m.room_id = p_room and m.member = p_key and m.left_at is null and m.member !~ '^~'
      and relay.member_tenant(m.member, null) is not distinct from relay.user_tenant(p_user);
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('ok', true);
end;
$function$;

commit;
