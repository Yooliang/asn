begin;
drop function if exists public.asn_relay_room_post_idem(uuid, jsonb, text, text, text, text, text[], boolean, uuid, bigint, integer, integer);
drop function if exists public.asn_relay_room_post_lookup(text, text, uuid);
drop index if exists relay.room_messages_client_uidx;
alter table relay.room_messages drop column if exists client_reply;
alter table relay.room_messages drop column if exists client_id;
alter table relay.room_messages drop column if exists client_node;
commit;
