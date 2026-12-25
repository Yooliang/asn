begin;

drop function if exists public.asn_relay_line_push_result(bigint, text, text);
drop function if exists public.asn_relay_line_push_claim(text, bigint, integer);
drop table if exists relay.line_push_log;
drop table if exists relay.line_push_state;

commit;
