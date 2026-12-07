-- 回復 20261207160000_jev_pair_usage.sql（#2780 A）：刪掉兩個函式與次數表（次數紀錄會一併刪除，沒有別的資料受影響）。
-- 要先把 relay Edge Function 退回沒有 jev_pair 動作的版本；否則該動作（預設關閉）若被開啟，會回 500 或在計數時失敗而回「判不出」，不影響其他動作。
begin;

drop function if exists public.asn_relay_jev_pair_note(text, text);
drop function if exists public.asn_relay_jev_pair_hit(text, integer, integer);
drop table if exists relay.jev_pair_usage;

commit;
