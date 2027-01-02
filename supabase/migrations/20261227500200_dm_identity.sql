create or replace function relay.dm_identity(p_node text, p_label text, p_user uuid) returns text
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_label text := nullif(btrim(p_label), '');
  v_owner uuid;
  v_screen boolean;
  v_main boolean;
  v_partner text;
  v_out text;
begin
  if p_user is not null then
    return 'u:' || p_user::text;
  end if;
  if p_node is null then
    return null;
  end if;
  select t.owner_user, coalesce(n.kind = 'web' or n.platform in ('android', 'ios'), false), coalesce(n.role = 'owner' or n.id = t.character_node, false)
    into v_owner, v_screen, v_main
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id
   where n.id = p_node and (n.owner_user is null or n.owner_user = t.owner_user);
  if v_owner is not null and (v_label = public.asn_person_alias(v_owner)
      or (v_label is null and (v_screen or v_main))) then
    return 'u:' || v_owner::text;
  end if;
  if v_label is not null then
    v_partner := relay.partner_resolve(p_node, v_label);
    if v_partner is not null then
      return 'p:' || v_partner;
    end if;
    if v_owner is not null and (v_screen or exists (
      select 1 from relay.asn_presence a join relay.nodes n on n.id = a.node
       where a.node = p_node and a.window_name = v_label and a.kind is null
         and coalesce(n.kind, '') <> 'cloud' and n.created_via is distinct from 'cloud-invite')) then
      return 'u:' || v_owner::text;
    end if;
  end if;
  v_out := 'n:' || p_node || coalesce('/' || v_label, '');
  return case when relay.dm_identity_ok(v_out) then v_out end;
end;
$function$;
revoke all on function relay.dm_identity(text, text, uuid) from public, anon, authenticated;
grant execute on function relay.dm_identity(text, text, uuid) to service_role;
