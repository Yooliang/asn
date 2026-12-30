begin;

create or replace function public.asn_relay_link_gone(p_tenant text, p_nodes jsonb)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_count integer;
begin
  update relay.asn_presence a set live_until = null
    from relay.nodes n, jsonb_to_recordset(p_nodes) as g(node text, at_ms bigint)
   where n.id = g.node and n.tenant_id::text = p_tenant
     and a.node = n.id and a.live_until is not null
     and a.updated_at <= to_timestamp(g.at_ms / 1000.0);
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;
revoke all on function public.asn_relay_link_gone(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_link_gone(text, jsonb) to service_role;

commit;
