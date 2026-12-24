begin;

drop function if exists public.asn_relay_link_take(text[], uuid, text, bigint);
drop function if exists relay.link_mail_view(uuid);
drop table if exists relay.link_log;
drop table if exists relay.link_seq;

commit;
