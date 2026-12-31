begin;

drop function if exists public.asn_relay_group_card_default_set(uuid, text, integer, integer, integer);
drop function if exists public.asn_relay_card_default_get(text);

commit;
