begin;

set local lock_timeout = '5s';

drop function if exists public.asn_relay_key_state(text);
drop trigger if exists nodes_keep_revoked_key on relay.nodes;
drop function if exists relay.keep_revoked_key();
drop index if exists relay.nodes_revoked_key_hash;
alter table relay.nodes drop column if exists revoked_key_hash;

commit;
