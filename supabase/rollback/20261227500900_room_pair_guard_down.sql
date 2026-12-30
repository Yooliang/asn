begin;

set local lock_timeout = '5s';

drop trigger if exists rooms_pair_guard on relay.rooms;
drop function if exists relay.rooms_pair_guard();

commit;
