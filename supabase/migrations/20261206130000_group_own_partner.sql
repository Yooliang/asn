-- 群組「帶進來」也能登記已關閉（離線）的夥伴。
-- 背景：asn_relay_group_ai_add（帶進來）、asn_relay_group_create（建群組時帶夥伴）、asn_relay_group_upgrade（一對一升級時加夥伴）
--   都用 relay.group_own_window 判斷「這個成員鍵是不是呼叫者名下的視窗」。它的最後一關是 relay.room_key_ok，
--   要求名單（relay.roster）有同名的一列；名單只有開著的視窗才有，關掉的視窗下一輪就從名單消失，
--   所以夥伴已經關閉時，夥伴資料（relay.partners）明明還在，卻被擋成 bad_member。
--   擁有者 2026-12-06 裁示：離線的夥伴也要能被登記進群組（只是登記成成員，不補傳訊息）。
-- 做法：
--   1. 新增 relay.group_own_partner(成員鍵, 租戶)：成員鍵（節點~名字）經 relay.room_member_partner 換成夥伴編號
--      （名字換編號仍只走那一支，裡面只認目前的名字、節點也在裡面比對），並且同時成立才回 true：
--        (a) 這位夥伴所在的節點狀態是 active，而且屬於傳進來的租戶；
--        (b) 這個租戶沒有封存這位夥伴（編號當鍵、或舊格式「n:節點/名字」當鍵都算封存）。
--      成員鍵的形狀：長度 3～120、不以 ~ 開頭、~ 前面要有節點（最短 3 字：節點、~、名字各至少一字；
--      relay.room_key_ok 的長度是 1～120，實際可用的範圍相同）。
--   2. relay.group_own_window 的最後一關由「relay.room_key_ok」改成「relay.room_key_ok 或 relay.group_own_partner」；
--      前面的限制（不是空值、不以 ~ 開頭、~ 前面要有節點）一個字不動。在線的視窗照舊走 room_key_ok，結果與以前相同。
-- 安全限制：
--   - 租戶只用參數，由呼叫端（asn_relay_group_ai_add 等）從簽章使用者導出；新函式不收任何額外的請求參數。
--     租戶是空值一律不通過（用等號比對，不是 is not distinct from）。
--   - 夥伴要在這個租戶名下的節點上；別租戶的夥伴、沒有夥伴資料的名字、名字已讓出（目前名字是空）的夥伴一律不放行。
--   - 已封存的夥伴不放行。
--   - 新函式不開給 public、anon、authenticated，只供資料庫內的函式呼叫（與 relay.room_member_partner 同一種做法）。
-- 不動：relay.room_key_ok、relay.roster、asn_relay_list、asn_relay_group_create／asn_relay_group_ai_add／asn_relay_group_upgrade 三支函式本體
--   一個字都不動；不新增表、不改欄位、套用時不轉換、不刪任何既有資料。
-- relay.group_own_window 原本沒有另外 grant／revoke（20261023170200 只對 public.asn_relay_group_% 做授權），
--   create or replace 不會重設權限，本張也不為它新增 grant。
-- 部署順序：只有後台這兩支函式，不需要動 Edge；舊版用戶端不受影響（回傳的欄位與錯誤碼都沒變，只是原本被擋的離線夥伴現在放行）。
-- 回復：supabase/rollback/20261206130000_group_own_partner_down.sql（relay.group_own_window 換回上一版、拿掉 relay.group_own_partner；沒有資料要還原）
begin;

-- relay.group_own_partner(text, uuid)（新）：這個成員鍵是不是呼叫者租戶名下、沒封存的夥伴（不看名單，所以離線的也算）
create or replace function relay.group_own_partner(p_key text, p_tenant uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select p_key is not null
    and char_length(p_key) between 3 and 120
    and p_key !~ '^~'
    and position('~' in p_key) > 1
    and exists (
      select 1
      from relay.partners p
      join relay.nodes n on n.id = p.node
      -- 先算一次：STABLE 函式放在比對式裡，循序掃描時每一列都會重算
      where p.partner_id = (select relay.room_member_partner(p_key))
        and n.status = 'active'
        and n.tenant_id = p_tenant
        and not exists (
          select 1 from relay.partner_archives a
          where a.tenant_id is not distinct from p_tenant
            and (a.key = p.partner_id or a.key = 'n:' || p.node || '/' || p.current_name)));
$function$;
revoke all on function relay.group_own_partner(text, uuid) from public, anon, authenticated;

-- relay.group_own_window(text, uuid)（原定義：20261023170200_groups_p1a_actions.sql）
create or replace function relay.group_own_window(p_key text, p_tenant uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select p_key is not null and p_key !~ '^~' and position('~' in p_key) > 1 and (relay.room_key_ok(p_key, p_tenant) or relay.group_own_partner(p_key, p_tenant));
$function$;

commit;
