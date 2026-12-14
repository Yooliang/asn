-- #2479 T05 夥伴名字上限放寬到 60 字（原本 40）。只放寬兩道限制，不改資料、不改簽章、不改權限。
--   1. public.asn_relay_launch_name_ok：開新夥伴（asn_relay_launch）與改名（asn_relay_partner_op）共用的名字規則。
--      屬性和原定義相同（immutable、空 search_path，不是 security definer）；create or replace 保留既有權限。
--   2. relay.partner_ops.new_name 的欄位限制。
--   名單、夥伴紀錄、舊名紀錄本來就是 60，不用動。ASN 自己的暱稱、設備名、帳號名的 40 是別的規則，不動。
-- 部署順序：先本 migration、再 relay 函式（Edge）。反過來的話 41～60 字的名字會通過 Edge、被資料庫擋成 bad_name。
--   舊版電腦端收到 41～60 字的改名或開夥伴要求，會用自己的 40 字規則回失敗（白話原因），不會壞。
-- 回復：supabase/sql/rollback/20261130810000_partner_name_60_down.sql
begin;

create or replace function public.asn_relay_launch_name_ok(p_name text)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select p_name is not null and p_name ~ '^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿-]{0,59}$';
$function$;

alter table relay.partner_ops drop constraint if exists partner_ops_new_name_check;
alter table relay.partner_ops add constraint partner_ops_new_name_check check (new_name is null or char_length(new_name) between 1 and 60);

commit;
