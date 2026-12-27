begin;

create or replace function public.asn_relay_link_cmd_node(p_node text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_link_cmd_target(n.bell_topic) from relay.nodes n where n.id = p_node;
$function$;
revoke all on function public.asn_relay_link_cmd_node(text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_cmd_node(text) to service_role;

commit;
