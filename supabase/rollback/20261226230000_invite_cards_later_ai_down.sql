begin;

drop trigger if exists room_members_invited_cards on relay.room_members;
drop function if exists relay.room_ai_invited_cards();

commit;
