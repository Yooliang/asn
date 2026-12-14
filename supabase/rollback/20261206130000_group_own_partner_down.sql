-- 回復 20261206130000_group_own_partner.sql：relay.group_own_window 換回套用前的原文（最後一關只有 relay.room_key_ok，離線的夥伴又會被擋成 bad_member），
-- 再拿掉新增的 relay.group_own_partner。順序不能反：要先換回 group_own_window（它還在呼叫 group_own_partner），才能刪。
-- 資料不動：本張沒有改表、沒有刪任何列；已經登記進群組的離線夥伴留在群組裡，只是之後不能再新增。
begin;

-- relay.group_own_window(text, uuid)（原定義：20261023170200_groups_p1a_actions.sql）
create or replace function relay.group_own_window(p_key text, p_tenant uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select p_key is not null and p_key !~ '^~' and position('~' in p_key) > 1 and relay.room_key_ok(p_key, p_tenant);
$function$;

drop function relay.group_own_partner(text, uuid);

commit;
