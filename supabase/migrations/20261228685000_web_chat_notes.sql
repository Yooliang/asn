begin;

set local lock_timeout = '5s';

create or replace function relay.web_notes_since(p_node text) returns timestamptz
 language sql stable security definer set search_path to ''
as $function$
  select now() - interval '1 hour' from relay.nodes n where n.id = p_node and n.kind = 'web'
$function$;
revoke all on function relay.web_notes_since(text) from public, anon, authenticated;

create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[], p_after_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
  v_notes timestamptz := relay.web_notes_since(p_node);
begin
  if relay.dm_rooms_on_node(p_node) then
    return relay.dm_inbox(p_node, null, null, p_exclude_agents, p_after_at, p_after_id, p_limit);
  end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (m.kind is null or m.kind not like 'sys:%' or m.created_at > v_notes)
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
      and (p_after_at is null or (m.created_at, m.id) > (p_after_at, p_after_id))
    order by m.created_at, m.id limit least(greatest(coalesce(p_limit, 50), 1), 50)
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[], timestamp with time zone, uuid, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[], timestamp with time zone, uuid, integer) to service_role;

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
         and (select count(*) from (select 1 from relay.messages m where m.to_node = n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%') limit 100) c) < 100))
     order by s.live desc nulls last, s.at desc nulls last, n.id limit 10
  ) t;
$function$;
revoke all on function relay.web_lane_targets(uuid, uuid, text) from public, anon, authenticated;

create or replace function relay.dm_waiting(p_node text, p_label text, p_partner_id text, p_exclude text[])
 returns table (at timestamptz, id uuid, stored boolean, room_id text, seq bigint, identity text, desk text)
 language sql stable security definer set search_path to '' set jit to off
as $function$
  select m.created_at, m.id, true, l.room_id, l.seq, k.identity, m.to_agent
    from relay.messages m
    left join relay.dm_legacy_ids l on l.legacy_id = m.id
    left join relay.room_messages t on t.room_id = l.room_id and t.seq = l.seq
    left join relay.room_members k on k.room_id = l.room_id and k.identity <> t.from_identity
   where m.to_node = p_node and m.acked_at is null
     and case when p_partner_id is not null then relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id)
              when p_label is not null then m.to_agent is not distinct from p_label
              else (m.kind is null or m.kind not like 'sys:%' or m.created_at > (select relay.web_notes_since(p_node))) and coalesce(m.to_agent, '') <> all (coalesce(p_exclude, '{}')) end
     and (l.room_id is null or t.from_kind = 'system'
          or (relay.dm_identity_has_node(k.identity, p_node) and not relay.pair_done(l.room_id, k.identity, p_node, l.seq, t.at)))
  union all
  select m.at, m.legacy_id, false, m.room_id, m.seq, d.identity, d.desk
    from relay.pair_desks(p_node, p_label, p_partner_id) d
    left join relay.room_cursors c on c.room_id = d.room_id and c.identity = d.identity and c.node = p_node
    cross join lateral (select x.* from relay.room_messages x where x.room_id = d.room_id and x.seq > coalesce(c.acked_seq, 0) offset 0) m
   where d.last_seq > coalesce(c.acked_seq, 0) and coalesce(d.desk, '') <> all (coalesce(p_exclude, '{}')) and m.legacy_id is not null and m.from_identity is distinct from d.identity
     and case when m.from_kind is distinct from 'system' then not (m.seq <@ coalesce(c.acked_ahead, '{}'))
              else d.identity like 'u:%' and (coalesce(p_label, p_partner_id) is not null or m.at > (select relay.web_notes_since(p_node))) and m.seq > coalesce(c.delivered_seq, 0) end
     and (c.room_id is not null or not relay.pair_done(m.room_id, d.identity, p_node, m.seq, m.at))
     and not exists (select 1 from relay.dm_legacy_ids l join relay.messages o on o.id = l.legacy_id where l.room_id = m.room_id and l.seq = m.seq and o.to_node = p_node)
$function$;
revoke all on function relay.dm_waiting(text, text, text, text[]) from public, anon, authenticated;
grant execute on function relay.dm_waiting(text, text, text, text[]) to service_role;

create or replace function public.asn_relay_link_take(p_topics text[], p_mail uuid default null, p_room text default null, p_room_seq bigint default null, p_pin boolean default false)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_user uuid;
  v_seq bigint;
  v_items jsonb;
  v_out jsonb := '[]'::jsonb;
  v_notices boolean := p_mail is null and p_room is null;
  r record;
begin
  for v_n in
    select n.* from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.bell_topic = any(p_topics) and n.status = 'active' and t.status = 'active' and t.features->'link_push' = 'true'::jsonb
       and (p_room is null or n.kind = 'web')
     order by n.id
  loop
    if v_n.kind = 'web' and not exists (select 1 from relay.web_sessions s where s.node_id = v_n.id and public.asn_relay_web_session_valid(s.session_id)
         and (not coalesce(p_pin, false) or relay.web_pin_state(s.user_id, s.opened_at) = '{}'::jsonb)) then
      continue;
    end if;
    v_user := case when v_n.kind = 'web' then v_n.owner_user end;
    v_items := '[]'::jsonb;
    insert into relay.link_seq (node, seq) values (v_n.id, floor(extract(epoch from now()))::bigint) on conflict (node) do nothing;
    select s.seq into v_seq from relay.link_seq s where s.node = v_n.id for update;
    for r in
      select x.* from (
        select m.id as mail_id, null::text as room_id, null::bigint as room_seq, m.created_at as at
          from relay.messages m
         where p_room is null and m.to_node = v_n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%' or m.created_at > relay.web_notes_since(v_n.id))
           and (m.id = p_mail or m.fanout_id = p_mail or (v_notices and m.kind is not null and m.created_at > now() - interval '10 minutes'))
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.mail_id = m.id)
        union all
        select null, g.room_id, g.seq, g.at
          from relay.room_members mb
          join relay.rooms rr on rr.id = mb.room_id
          join relay.room_messages g on g.room_id = mb.room_id and g.seq > mb.visible_from_seq
           and g.seq >= case when v_notices then rr.last_seq - 19 else p_room_seq end
         where p_mail is null and v_user is not null and mb.member = '~u:' || v_user::text and relay.room_is_member(mb.room_id, mb.member)
           and case when v_notices then g.from_kind = 'system' and g.at > now() - interval '10 minutes'
                    else mb.room_id = p_room and g.seq = p_room_seq end
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.room_id = g.room_id and l.room_seq = g.seq)
      ) x
      order by x.at, x.mail_id, x.room_id, x.room_seq
      limit 50
    loop
      v_seq := v_seq + 1;
      insert into relay.link_log (node, seq, mail_id, room_id, room_seq) values (v_n.id, v_seq, r.mail_id, r.room_id, r.room_seq);
      v_items := v_items || jsonb_build_array(jsonb_build_object('seq', v_seq)
        || case when r.mail_id is not null then jsonb_build_object('mail', relay.link_mail_view(r.mail_id))
                else jsonb_build_object('room', r.room_id, 'room_seq', r.room_seq) end);
    end loop;
    if jsonb_array_length(v_items) > 0 then
      update relay.link_seq set seq = v_seq where node = v_n.id;
      delete from relay.link_log where node = v_n.id and at < now() - interval '3 days';
      v_out := v_out || jsonb_build_array(jsonb_build_object('node', v_n.id, 'tenant', v_n.tenant_id, 'user', v_user, 'items', v_items));
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_link_take(text[], uuid, text, bigint, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_link_take(text[], uuid, text, bigint, boolean) to service_role;

commit;
