begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION relay.device_replace_old_nodes(p_new text)
 RETURNS TABLE(node text, label text, last_seen timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select o.id, relay.device_label(o.id), s.last_seen
    from relay.nodes n
    join relay.nodes o on o.owner_user = n.owner_user and o.tenant_id is not distinct from n.tenant_id
    join relay.tenants t on t.id = n.tenant_id and t.owner_user = n.owner_user
    cross join lateral (
      select greatest(o.last_seen_at, (select max(p.updated_at) from relay.asn_presence p where p.node = o.id)) as last_seen
    ) s
   where n.id = p_new
     and n.status = 'active'
     and n.platform is not null
     and coalesce(n.kind, '') <> 'web'
     and not coalesce(t.features -> 'device_prefs' -> 'removed' ? n.id, false)
     and o.id <> n.id
     and o.status = 'active'
     and o.platform = n.platform
     and coalesce(o.kind, '') <> 'web'
     and not coalesce(t.features -> 'device_prefs' -> 'removed' ? o.id, false)
     and s.last_seen is not null
     and s.last_seen < now() - relay.online_window()
     and s.last_seen < n.created_at
   order by s.last_seen desc nulls last, o.id;
$function$;

CREATE OR REPLACE FUNCTION public.asn_device_replace_candidates(p_user uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_user is null or p_actor is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_actor) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('cards', coalesce((
    select jsonb_agg(jsonb_build_object(
        'node', n.id,
        'name', relay.device_label(n.id),
        'platform', n.platform,
        'created_at', n.created_at,
        'candidates', c.arr) order by n.created_at desc, n.id)
      from relay.nodes n
      cross join lateral (
        select jsonb_agg(jsonb_build_object('node', o.node, 'name', o.label, 'last_seen', o.last_seen,
            'renames', not n.name_by_owner and relay.device_name_ok(btrim(coalesce(r.name, '')))) order by o.last_seen desc nulls last, o.node) as arr
          from relay.device_replace_old_nodes(n.id) o
          join relay.nodes r on r.id = o.node
      ) c
     where n.owner_user = p_user and n.status = 'active'
       and n.platform is not null and coalesce(n.kind, '') <> 'web'
       and n.replace_asked_at is null
       and n.created_at > now() - relay.device_replace_new_within()
       and c.arr is not null
       and public.asn_user_owns_node(p_user, n.id)
  ), '[]'::jsonb));
end;
$function$;
revoke all on function public.asn_device_replace_candidates(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_device_replace_candidates(uuid, text) to service_role;

commit;
