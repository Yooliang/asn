-- 回復 20261208100000_partner_claim.sql（#2903 第 1 張）：刪掉要號函式與鍵對照表。
-- 要先把 relay Edge Function 退回沒有 partner_claim 動作的版本；否則該動作會回 404（函式不存在）。
-- 已經由要號發出的夥伴（relay.partners 的列）不動：它們已是正式夥伴，留著。
begin;

drop function if exists public.asn_relay_partner_claim(text, text, text, text);
drop table if exists relay.partner_claims;

commit;
