begin;

create or replace function public.asn_relay_link_cmd_target(p_topic text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object('node', n.id, 'tenant', n.tenant_id)
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id
   where n.bell_topic = p_topic and n.status = 'active'
     and coalesce(n.kind, '') not in ('web', 'cloud')
     and t.features->'link_push' = 'true'::jsonb;
$function$;
revoke all on function public.asn_relay_link_cmd_target(text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_cmd_target(text) to service_role;

commit;
