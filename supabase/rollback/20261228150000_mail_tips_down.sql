begin;

drop trigger if exists messages_keep_tips on relay.messages;
drop trigger if exists room_messages_keep_tips on relay.room_messages;
drop function if exists public.asn_relay_tip_texts(integer[]);
drop function if exists public.asn_relay_room_tips(text, text, text, bigint[]);
drop function if exists public.asn_relay_mail_tips(text, uuid[]);
drop function if exists relay.mail_tip_view(relay.mail_tips, text, text);
drop function if exists relay.room_messages_keep_tips();
drop function if exists relay.messages_keep_tips();
drop function if exists relay.room_tip_keep(relay.room_messages, text[]);
drop function if exists relay.mail_tip_keep(relay.messages);
drop function if exists relay.mail_tip_sender(relay.messages);
drop function if exists relay.room_tip_sender(relay.room_messages, text);
drop function if exists relay.mail_tip_status(jsonb, jsonb, text);
drop function if exists relay.mail_tip_person(text, jsonb);
drop function if exists relay.mail_tip_acts(text, boolean, boolean);
drop function if exists relay.mail_tip_time(timestamptz);
drop table if exists relay.mail_tips;
drop table if exists relay.mail_tip_texts;
drop function if exists relay.mail_tip_texts_keep();

commit;
