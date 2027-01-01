begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_key_state(p_key_hash text) returns text
 language sql stable security definer set search_path to ''
as $function$
  select case when exists (select 1 from relay.nodes n where n.revoked_key_hash = p_key_hash) then 'revoked' else 'unknown' end
$function$;
revoke all on function public.asn_relay_key_state(text) from public, anon, authenticated;
grant execute on function public.asn_relay_key_state(text) to service_role;

commit;
