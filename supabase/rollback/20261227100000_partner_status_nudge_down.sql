begin;

drop function if exists public.asn_relay_status_nudge(text, text);
alter table relay.partners drop column if exists last_status_nudge_at;

commit;
