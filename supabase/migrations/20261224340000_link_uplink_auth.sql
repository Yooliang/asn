begin;

create or replace function public.asn_relay_auth_link(p_node text, p_tenant uuid, p_key_tag text)
 returns table(id text, bell_topic text, role text, can_invite boolean, tenant_id uuid)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hash text;
begin
  select k.hash into v_hash
    from relay.nodes n
   cross join lateral (values (1, n.key_hash), (2, n.prev_key_hash)) k(ord, hash)
   where n.id = p_node and n.tenant_id = p_tenant and n.kind is distinct from 'web'
     and left(encode(sha256(convert_to('asn-link-key:' || k.hash, 'UTF8')), 'hex'), 32) = p_key_tag
   order by k.ord
   limit 1;
  if v_hash is null then
    return;
  end if;
  return query select a.id, a.bell_topic, a.role, a.can_invite, a.tenant_id
    from public.asn_relay_auth(v_hash) a where a.id = p_node;
end;
$function$;
revoke all on function public.asn_relay_auth_link(text, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_auth_link(text, uuid, text) to service_role;

commit;
