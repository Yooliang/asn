begin;

drop function if exists public.asn_relay_no_plugin_notice(text);
delete from relay.notice_priority where topic = 'no_plugin';

commit;
