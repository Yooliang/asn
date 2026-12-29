begin;

drop function if exists public.asn_relay_line_push_quota(text);
drop function if exists public.asn_relay_line_push_gate();
drop function if exists relay.line_push_limited();
drop function if exists relay.line_push_month_start();
drop index if exists relay.line_push_log_quota_at_idx;
delete from relay.notice_priority where topic = 'line_push_quota';

commit;
