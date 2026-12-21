begin;
drop function if exists public.asn_relay_line_identity_unbind(uuid);
drop function if exists public.asn_relay_line_identity_bind(text, uuid, text);
drop function if exists public.asn_relay_line_identity_find(text);
drop function if exists public.asn_relay_line_login_hit(text, text, integer, integer);
drop table if exists relay.line_login_hits;
drop table if exists relay.line_identities;
commit;
