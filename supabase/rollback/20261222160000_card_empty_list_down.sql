begin;

drop index if exists relay.room_card_log_partner_member_idx;
drop function if exists public.asn_relay_group_card_find(uuid, text, text);
drop function if exists public.asn_relay_group_card_empty_list(uuid, text);
drop function if exists relay.person_name(uuid);
drop function if exists relay.card_member_key(text, text, uuid);
drop function if exists relay.card_grant_room(uuid, uuid, text);

commit;
