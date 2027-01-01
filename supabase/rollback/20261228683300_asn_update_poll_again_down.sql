begin;

drop function if exists public.asn_relay_asn_update_poll(text, text, boolean);
alter table relay.asn_update_requests drop column if exists again_for;

commit;
