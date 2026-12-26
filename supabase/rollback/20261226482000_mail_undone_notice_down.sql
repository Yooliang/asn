begin;

drop function if exists public.asn_relay_mail_undone_notice(text, text, integer, integer, text);
delete from relay.notice_priority where topic = 'mail_undone';

commit;
