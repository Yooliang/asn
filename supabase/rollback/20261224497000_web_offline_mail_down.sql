begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION relay.web_lane_targets(p_tenant uuid, p_owner uuid, p_from text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object('node', t.id, 'bell', t.bell_topic) order by t.id), '[]'::jsonb)
  from (
    select n.id, n.bell_topic from relay.nodes n
     where n.tenant_id = p_tenant and n.status = 'active' and n.owner_user = p_owner and n.kind = 'web' and n.id <> p_from
       and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())
     order by n.id limit 10
  ) t;
$function$;

commit;
