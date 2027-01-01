begin;

create or replace function public.asn_relay_partner_quotas(p_node text)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_quotas jsonb := '{}';
  v_out jsonb := '{}';
  v_key text;
  r record;
begin
  select n.owner_user into v_owner from relay.nodes n where n.id = p_node and n.status = 'active';
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return v_out;
  end if;
  for r in
    select p.partner_id from relay.nodes n join relay.partners p on p.node = n.id
     where n.owner_user = v_owner and n.status = 'active' and public.asn_user_owns_node(v_owner, n.id)
       and (greatest(p.last_active_at, p.updated_at) > now() - interval '30 days'
            or exists (select 1 from relay.roster s where s.node = n.id and s.name = p.current_name and s.seen_at > now() - interval '30 days'))
     order by greatest(p.last_active_at, p.updated_at) desc nulls last, p.partner_id limit 500
  loop
    v_key := coalesce((select jsonb_build_array(a.user_id, a.vendor, a.account)::text from relay.partner_account(r.partner_id) a), '');
    if not v_quotas ? v_key then
      v_quotas := v_quotas || jsonb_build_object(v_key, public.asn_relay_partner_quota(r.partner_id));
    end if;
    v_out := v_out || jsonb_build_object(r.partner_id, jsonb_build_object('quota', v_quotas->v_key));
  end loop;
  return v_out;
end;
$function$;

revoke all on function public.asn_relay_partner_quotas(text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_quotas(text) to service_role;

commit;
