begin;

drop function if exists public.asn_relay_line_push_quota(text, text);
drop function if exists public.asn_relay_line_push_gate();
drop function if exists relay.line_push_month(timestamptz);
drop table if exists relay.line_push_quota_told;
drop table if exists relay.line_push_quota;
delete from relay.notice_priority where topic = 'line_push_quota';

commit;
