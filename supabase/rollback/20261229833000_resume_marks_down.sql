begin;

drop function if exists public.asn_relay_resume_waiting(text, uuid);
drop function if exists public.asn_relay_roster_keep(text, jsonb);

commit;
