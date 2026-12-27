begin;

create or replace function public.asn_relay_link_account(p_node text)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (
    select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.id = p_node and n.status = 'active' and t.features->'link_push' = 'true'::jsonb
  );
$function$;
revoke all on function public.asn_relay_link_account(text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_account(text) to service_role;

commit;
