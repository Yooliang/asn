begin;
drop function if exists public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer, boolean, integer, integer);
delete from relay.room_card_log where action = 'set' or amount = 0;
alter table relay.room_card_log drop constraint if exists room_card_log_action_check;
alter table relay.room_card_log add constraint room_card_log_action_check check (action in ('use', 'grant'));
alter table relay.room_card_log drop constraint if exists room_card_log_amount_check;
alter table relay.room_card_log add constraint room_card_log_amount_check check (amount > 0 and remaining >= 0);
commit;
