begin;

create or replace function public.asn_relay_card_default_get(p_node text)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
  select coalesce((
    select jsonb_build_object('ask', t.card_ask_default, 'exec', t.card_exec_default)
      from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.id = p_node and n.status = 'active'), jsonb_build_object('ask', null, 'exec', null));
$function$;

create or replace function public.asn_relay_group_card_default_set(p_user uuid, p_node text, p_ask integer, p_exec integer, p_max integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_max is null or p_max < 1 or p_ask is null or p_ask < 0 or p_ask > p_max or p_exec is null or p_exec < 0 or p_exec > p_max then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.tenants t set card_ask_default = p_ask, card_exec_default = p_exec
    from relay.nodes n where n.id = p_node and t.id = n.tenant_id and t.owner_user = p_user;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('ask', p_ask, 'exec', p_exec);
end;
$function$;

revoke all on function public.asn_relay_card_default_get(text) from public, anon, authenticated;
grant execute on function public.asn_relay_card_default_get(text) to service_role;
revoke all on function public.asn_relay_group_card_default_set(uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_default_set(uuid, text, integer, integer, integer) to service_role;

commit;
