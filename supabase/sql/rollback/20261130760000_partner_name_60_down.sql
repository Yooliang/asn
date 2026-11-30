-- 回復 20261130760000_partner_name_60.sql：兩道限制改回 40 字。不刪列、不改資料。
-- 欄位限制用 not valid 加回去：已經存在的 41～60 字紀錄留著不檢查，只擋之後新寫入的。
-- 順序：先把 relay 函式（Edge）退回舊版，再跑本檔。
begin;

create or replace function public.asn_relay_launch_name_ok(p_name text)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select p_name is not null and p_name ~ '^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿-]{0,39}$';
$function$;

alter table relay.partner_ops drop constraint if exists partner_ops_new_name_check;
alter table relay.partner_ops add constraint partner_ops_new_name_check check (new_name is null or char_length(new_name) between 1 and 40) not valid;

commit;
