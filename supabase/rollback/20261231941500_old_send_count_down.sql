begin;

set local lock_timeout = '5s';

drop function if exists public.asn_relay_old_send_report(integer);
drop function if exists public.asn_relay_old_send_count(text, uuid);
drop function if exists relay.old_send_route(text, uuid);
drop table if exists relay.old_send_daily;

commit;
