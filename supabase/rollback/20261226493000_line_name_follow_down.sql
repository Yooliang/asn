begin;

set local lock_timeout = '5s';

drop function if exists public.asn_relay_line_name_follow(uuid, text);
alter table relay.line_identities drop column if exists line_name;

commit;
