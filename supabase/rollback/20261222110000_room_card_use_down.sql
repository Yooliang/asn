begin;
drop function if exists public.asn_relay_room_card_use(text, text, text, bigint, text, integer, integer);
drop table if exists relay.room_card_log;
commit;
