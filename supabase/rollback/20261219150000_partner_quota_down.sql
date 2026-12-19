begin;

drop function if exists public.asn_relay_partner_quota_for(text, text);
drop function if exists public.asn_relay_partner_quota(text);
drop function if exists public.asn_relay_quota_state(jsonb, timestamptz);

commit;
