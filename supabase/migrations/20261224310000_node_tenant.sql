begin;

create or replace function public.asn_relay_node_tenant(p_node text)
 returns uuid
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select tenant_id from relay.nodes where id = p_node;
$function$;
revoke all on function public.asn_relay_node_tenant(text) from public, anon, authenticated;
grant execute on function public.asn_relay_node_tenant(text) to service_role;

commit;
