begin;

drop function if exists public.asn_relay_link_uplink_once(text, bigint);
drop table if exists relay.link_uplink_used;

commit;
