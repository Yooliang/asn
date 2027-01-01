begin;

set local lock_timeout = '5s';

create or replace function public.asn_chat_history(p_user uuid, p_node text, p_partner_node text, p_partner_agent text, p_limit integer default 100, p_partner_id text default null::text, p_before timestamptz default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_alias text := public.asn_person_alias(p_user);
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_pid text := null;
  v_out jsonb;
  v_on boolean := relay.dm_rooms_on_node(p_node);
  v_web boolean := coalesce((select n.kind = 'web' from relay.nodes n where n.id = p_node), false);
begin
  if not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_partner_node is null or p_partner_node !~ '^[A-Za-z0-9_-]{1,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;
  if p_partner_id is not null and exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.tenant_id = v_tenant) then
    v_pid := p_partner_id;
  end if;
  select coalesce(jsonb_agg(x.j order by x.at, x.gid), '[]'::jsonb) into v_out from (
    select g.gid, g.at, jsonb_build_object(
        'id', g.own_id, 'fanout_id', g.fanout_id, 'ids', g.ids, 'dir', g.dir, 'body', g.body, 'reply_to', g.reply_to,
        'created_at', g.at, 'delivered_at', g.delivered_at, 'acked_at', g.acked_at,
        'from_node', g.from_node,
        'kind', g.kind,
        'from_owner', coalesce((select n.owner_user is not null and n.owner_user = (select t.owner_user from relay.tenants t where t.id = v_tenant) from relay.nodes n where n.id = g.from_node), false),
        'from_node_name', (select nd.name from relay.nodes nd where nd.id = g.from_node and nd.tenant_id = v_tenant)) as j
    from (
      select * from (
      select coalesce(m.fanout_id, m.id) as gid,
             m.fanout_id as fanout_id,
             (array_agg(m.id order by coalesce(m.to_node = p_node, false) desc, m.created_at, m.id))[1] as own_id,
             array_agg(m.id order by m.created_at, m.id) as ids,
             case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
             min(m.created_at) as at,
             (array_agg(m.body order by m.created_at, m.id))[1] as body,
             (array_agg(m.reply_to order by m.created_at, m.id))[1] as reply_to,
             min(m.delivered_at) as delivered_at,
             min(m.acked_at) as acked_at,
             (array_agg(m.from_node order by m.created_at, m.id))[1] as from_node,
             (array_agg(m.kind order by m.created_at, m.id))[1] as kind
      from relay.messages m
      where m.tenant_id = v_tenant
        and m.person_user = p_user
        and m.created_at > now() - interval '90 days'
        and (p_before is null or m.created_at < p_before)
        and not (v_on and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))
        and (not v_web or m.kind is null or not relay.web_denied_notice(m.kind))
        and (
          (m.from_agent = v_alias and m.to_node = p_partner_node and coalesce(m.to_agent, '') = coalesce(p_partner_agent, '')
           and (v_pid is null or m.to_partner_id is null))
          or (m.from_agent is distinct from v_alias and m.from_node = p_partner_node and coalesce(m.from_agent, '') = coalesce(p_partner_agent, '')
           and (v_pid is null or m.from_partner_id is null))
          or (v_pid is not null and m.from_agent = v_alias and m.to_partner_id = v_pid)
          or (v_pid is not null and m.from_agent is distinct from v_alias and m.from_partner_id = v_pid)
        )
      group by coalesce(m.fanout_id, m.id), m.fanout_id
      order by min(m.created_at) desc, coalesce(m.fanout_id, m.id)
      limit v_limit
      ) o
      union all
      select h.* from relay.pair_history(p_user, p_partner_node, $4, v_pid, p_before, v_limit) h where v_on
      order by at desc, gid
      limit v_limit
    ) g
  ) x;
  return jsonb_build_object('messages', v_out);
end;
$function$;

create or replace function relay.pair_history(p_user uuid, p_to_node text, p_to_label text, p_partner_id text, p_before timestamptz, p_limit integer)
 returns table (gid uuid, fanout_id uuid, own_id uuid, ids uuid[], dir text, at timestamptz, body text, reply_to uuid, delivered_at timestamptz, acked_at timestamptz, from_node text, kind text)
 language sql stable security definer set search_path to ''
as $function$
  select (m).legacy_id, case when (m).from_identity <> x.me then (m).legacy_id end, (m).legacy_id,
         (select array_agg(l.legacy_id order by l.legacy_id) from relay.dm_legacy_ids l where l.room_id = (m).room_id and l.seq = (m).seq),
         case when (m).from_identity = x.me then 'me' else 'them' end, (m).at, (m).body, relay.pair_reply_ref(m),
         (z.j ->> 'delivered_at')::timestamptz, (z.j ->> 'acked_at')::timestamptz, (m).from_node, relay.pair_kind(m)
    from (
      select m, i.me from (select 'u:' || p_user::text as me) i
        cross join (select distinct u.v from unnest(array['p:' || p_partner_id, relay.dm_identity(p_to_node, p_to_label, null),
          'n:' || p_to_node || coalesce('/' || nullif(p_to_label, ''), '')]) u(v)
                     where u.v is not null and (p_partner_id is null or u.v not like 'p:%' or u.v = 'p:' || p_partner_id)) o
        join relay.rooms r on r.kind = 'pair' and r.archived_at is null
          and r.pair_a = least(i.me collate "C", o.v collate "C") and r.pair_b = greatest(i.me collate "C", o.v collate "C")
        join relay.room_messages m on m.room_id = r.id and m.legacy_id is not null
       where m.at > now() - interval '90 days' and (p_before is null or m.at < p_before)
       order by m.at desc, m.legacy_id limit p_limit
    ) x cross join lateral (select relay.pair_status((x.m).room_id, (x.m).seq, (x.m).from_identity) as j) z
$function$;

revoke all on function public.asn_chat_history(uuid, text, text, text, integer, text, timestamptz) from public, anon, authenticated;
grant execute on function public.asn_chat_history(uuid, text, text, text, integer, text, timestamptz) to service_role;

revoke all on function relay.pair_history(uuid, text, text, text, timestamptz, integer) from public, anon, authenticated;
grant execute on function relay.pair_history(uuid, text, text, text, timestamptz, integer) to service_role;

commit;
