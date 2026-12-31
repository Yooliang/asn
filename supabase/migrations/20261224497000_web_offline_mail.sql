begin;

set local lock_timeout = '5s';

create or replace function relay.web_lane_targets(p_tenant uuid, p_owner uuid, p_from text)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('node', t.id, 'bell', t.bell) order by t.id), '[]'::jsonb)
  from (
    select n.id, case when s.live then n.bell_topic end as bell
      from relay.nodes n
      cross join lateral (
        select max(p.updated_at) as at, max(p.updated_at) > now() - relay.online_window() as live
          from relay.asn_presence p where p.node = n.id
      ) s
     where n.tenant_id = p_tenant and n.status = 'active' and n.owner_user = p_owner and n.kind = 'web' and n.id <> p_from
       and (s.live or (
         exists (select 1 from relay.web_sessions w
                  where w.node_id = n.id and w.signed_out_at is null
                    and w.last_seen_at >= now() - relay.web_idle_for(p_owner)
                    and w.first_seen_at >= now() - relay.web_max_age())
         and (select count(*) from (select 1 from relay.messages m where m.to_node = n.id and m.acked_at is null limit 100) c) < 100))
     order by s.live desc nulls last, s.at desc nulls last, n.id limit 10
  ) t;
$function$;

commit;
