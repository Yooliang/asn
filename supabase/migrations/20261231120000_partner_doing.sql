begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_doing_link(p_host text, p_viewer text, p_partner text, p_pin boolean default false)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('tenant', h.tenant_id)
    from relay.nodes h
    join relay.tenants t on t.id = h.tenant_id and t.owner_user = h.owner_user
    join relay.nodes v on v.tenant_id = h.tenant_id and v.owner_user = h.owner_user and v.id <> h.id
    join relay.partners p on p.node = h.id
   where h.id = p_host and v.id = p_viewer and p.partner_id = p_partner
     and public.asn_relay_link_cmd_node(h.id) is not null
     and jsonb_array_length(public.asn_relay_link_news_nodes(p_topics => array[v.bell_topic], p_pin => p_pin)) = 1;
$function$;
revoke all on function public.asn_relay_doing_link(text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_doing_link(text, text, text, boolean) to service_role;

commit;
