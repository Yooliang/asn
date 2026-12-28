begin;

set local lock_timeout = '5s';

alter table relay.room_messages add column reply_to_legacy uuid;

create or replace function relay.dm_recent(p_node text) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select ((select count(distinct coalesce(m.fanout_id, m.id)) from relay.messages m where m.from_node = p_node and m.created_at > now() - interval '1 minute')
        + (select count(*) from relay.room_messages m where m.from_node = p_node and m.at > now() - interval '1 minute'))::integer
$function$;

create or replace function relay.dm_sent(p_node text, p_client_id uuid) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select jsonb_build_object('room', m.room_id, 'seq', m.seq, 'id', m.legacy_id) from relay.room_messages m where m.from_node = p_node and m.client_id = p_client_id),
    (select jsonb_strip_nulls(jsonb_build_object('room', l.room_id, 'seq', l.seq, 'id', m.id))
       from relay.messages m left join relay.dm_legacy_ids l on l.legacy_id = m.id where m.from_node = p_node and m.client_id = p_client_id))
$function$;

create or replace function relay.dm_seat_known(p_identity text) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select p_identity not like 'n:%' or position('/' in p_identity) = 0
      or exists (select 1 from relay.roster r where r.node = split_part(substr(p_identity, 3), '/', 1) and r.name = substr(p_identity, position('/' in p_identity) + 1))
      or exists (select 1 from relay.asn_presence a where a.node = split_part(substr(p_identity, 3), '/', 1) and a.window_name = substr(p_identity, position('/' in p_identity) + 1))
$function$;

create or replace function relay.pair_put(p_room text, p_me text, p_node text, p_label text, p_signed boolean, p_body text, p_reply_to_seq bigint, p_reply_to_legacy uuid,
  p_expects_reply boolean, p_client_id uuid, p_voice boolean, p_forwarded_from text, p_push boolean) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_peer text := (select m.identity from relay.room_members m where m.room_id = p_room and m.identity <> p_me);
  v_label text := nullif(btrim(p_label), '');
  v_legacy uuid := gen_random_uuid();
  v_seq bigint;
begin
  v_seq := relay.room_append(p_room, relay.pair_member_key(p_me), case when p_signed then 'owner' else 'member' end, p_body, '{}'::text[],
                             case when p_me like 'u:%' then 'human' else 'ai' end, false,
                             (select t.owner_user from relay.tenants t where t.id = relay.node_tenant(p_node)));
  update relay.room_messages
     set from_identity = p_me, from_node = p_node, owner_signed = p_signed, expects_reply = p_expects_reply, client_id = p_client_id,
         voice = coalesce(p_voice, false), reply_to_seq = p_reply_to_seq, reply_to_legacy = p_reply_to_legacy, legacy_id = v_legacy, forwarded_from = p_forwarded_from,
         push_due = case when p_push and v_peer like 'u:%' then now() end
   where room_id = p_room and seq = v_seq;
  insert into relay.dm_legacy_ids (legacy_id, room_id, seq) values (v_legacy, p_room, v_seq);
  if not exists (select 1 from relay.room_messages m join relay.room_members me on me.room_id = m.room_id and me.identity = p_me
                  where m.room_id = p_room and m.seq > greatest(me.read_seq, me.visible_from_seq) and m.seq < v_seq and m.from_identity is distinct from p_me and m.from_kind is distinct from 'system') then
    perform relay.pair_mark_read(p_room, p_me, v_seq);
  end if;
  if p_me not like 'u:%' then
    delete from relay.partner_archives a where a.key in (substr(p_me, 3), 'n:' || p_node || '/' || v_label);
  end if;
  return jsonb_build_object('room', p_room, 'seq', v_seq, 'id', v_legacy, 'from', p_me, 'push', v_peer like 'u:%',
                            'bell_topics', to_jsonb(relay.pair_wake_bells(v_peer)), 'sync_topics', to_jsonb(relay.pair_sync_bells(p_me, p_node)));
end;
$function$;

create or replace function public.asn_relay_pair_post(
  p_node text, p_label text, p_signed_user uuid, p_room text, p_body text,
  p_reply_to_seq bigint default null, p_expects_reply boolean default null, p_client_id uuid default null, p_voice boolean default false) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := relay.pair_actor(p_room, p_node, p_label, p_signed_user);
  v_label text := nullif(btrim(p_label), '');
  v_peer text;
  v_reply bigint;
  v_old jsonb;
begin
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  if v_me is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  if v_label is not null and v_me not like 'u:%' and not exists (select 1 from relay.roster r where r.node = p_node and r.name = v_label) then
    return jsonb_build_object('error', 'unknown_agent');
  end if;
  if p_client_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('asn_send_idem:' || p_node || ':' || p_client_id::text, 0));
    v_old := relay.dm_sent(p_node, p_client_id);
    if v_old is not null then
      return v_old || jsonb_build_object('duplicate', true);
    end if;
  end if;
  select m.identity into v_peer from relay.room_members m where m.room_id = p_room and m.identity <> v_me;
  if exists (select 1 from relay.partners p join relay.roster r on r.node = p.node and r.name = p.current_name
              where v_peer = 'p:' || p.partner_id and p.partner_id = substr(v_peer, 3) and r.receivable = false)
     or exists (select 1 from relay.roster r where v_peer like 'n:%' and r.node = split_part(substr(v_peer, 3), '/', 1)
                  and r.name = substr(v_peer, position('/' in v_peer) + 1) and r.receivable = false) then
    return jsonb_build_object('error', 'not_receivable');
  end if;
  if relay.dm_recent(p_node) >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select m.seq into v_reply from relay.room_messages m
   where m.room_id = p_room and m.seq = p_reply_to_seq and m.from_kind is distinct from 'system';
  return relay.pair_put(p_room, v_me, p_node, p_label, public.asn_user_owns_node(p_signed_user, p_node), p_body, v_reply, null, p_expects_reply, p_client_id, p_voice, null, true);
end;
$function$;

create or replace function relay.dm_replied(p_id uuid) returns timestamptz
 language sql stable security definer set search_path to ''
as $function$
  select min(m.at) from relay.room_messages m where m.reply_to_legacy = p_id
$function$;

create or replace function relay.pair_status(p_room text, p_seq bigint, p_from text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
    'delivered_at', (select min(coalesce(c.delivered_at, c.created_at)) from relay.room_cursors c
                      where c.room_id = p_room and c.identity = o.identity and c.delivered_seq >= p_seq),
    'acked_at', least(
      case when o.read_seq >= p_seq then coalesce(o.read_at, (select m.at from relay.room_messages m where m.room_id = p_room and m.seq = p_seq)) end,
      (select min(coalesce(c.acked_at, c.created_at)) from relay.room_cursors c
        where c.room_id = p_room and c.identity = o.identity and o.identity not like 'u:%' and (c.acked_seq >= p_seq or p_seq <@ c.acked_ahead))),
    'replied_at', least(
      (select min(m.at) from relay.room_messages m
        where m.room_id = p_room and m.seq > p_seq and m.reply_to_seq = p_seq and m.from_identity = o.identity and m.from_kind is distinct from 'system'),
      (select min(q.at) from relay.dm_legacy_ids l join relay.room_messages q on q.reply_to_legacy = l.legacy_id
        where l.room_id = p_room and l.seq = p_seq and relay.dm_identity_has_node(o.identity, q.from_node))))
    from relay.room_members o where o.room_id = p_room and o.identity <> p_from
$function$;

create or replace function relay.pair_send(p_from_node text, p_from_label text, p_to_node text, p_to_label text, p_body text, p_reply_to uuid,
  p_expects_reply boolean, p_signed_user uuid, p_as_person boolean) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_tenant uuid := relay.node_tenant(p_from_node);
  v_owner uuid := (select t.owner_user from relay.tenants t where t.id = relay.node_tenant(p_from_node));
  v_alias text := public.asn_person_alias(v_owner);
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_from_node);
  v_label text := nullif(btrim(p_to_label), '');
  v_me text;
  v_peer text;
  v_room text;
  v_reply record;
  v_name text;
  v_out jsonb;
begin
  if not relay.dm_rooms_on_node(p_from_node) or p_body is null or char_length(p_body) not between 1 and 20000 then
    return null;
  end if;
  if relay.dm_recent(p_from_node) >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if p_to_node = v_alias or (p_to_node = 'XISU' and (v_label is null or v_label ~ '^u:[0-9a-f]{12}$') and not exists (select 1 from relay.nodes where id = 'XISU')) then
    v_peer := 'u:' || v_owner::text;
  elsif exists (select 1 from relay.nodes n where n.id = p_to_node and n.status = 'active' and n.tenant_id = v_tenant) then
    v_peer := relay.dm_identity(p_to_node, v_label, null);
  end if;
  v_me := case when coalesce(p_as_person, false) and v_signed then 'u:' || v_owner::text else relay.dm_identity(p_from_node, p_from_label, null) end;
  if v_me is null or v_peer is null or v_me = v_peer or (v_me like 'u:%' and not v_signed) or not relay.dm_seat_known(v_me) or not relay.dm_seat_known(v_peer) then
    return null;
  end if;
  v_room := relay.pair_room(v_me, v_peer, v_tenant, v_owner);
  if v_room is null then
    return null;
  end if;
  select l.room_id, l.seq, coalesce(q.legacy_id, o.fanout_id, o.id) as id into v_reply
    from (select p_reply_to as id) a
    left join relay.messages o on o.id = a.id and o.tenant_id = v_tenant
    left join relay.dm_legacy_ids l on l.legacy_id = a.id and exists (select 1 from relay.rooms r where r.id = l.room_id and r.tenant_id = v_tenant)
    left join relay.room_messages q on q.room_id = l.room_id and q.seq = l.seq;
  v_name := case when v_peer like 'p:%' then relay.partner_name_on(p_to_node, substr(v_peer, 3)) end;
  v_out := relay.pair_put(v_room, v_me, p_from_node, p_from_label, v_signed, p_body,
    case when v_reply.room_id = v_room then v_reply.seq end, case when v_reply.room_id is distinct from v_room then v_reply.id end,
    p_expects_reply, null, false, case when v_name <> v_label then v_label end, false);
  return jsonb_build_object('id', v_out -> 'id', 'bell_topic', v_out -> 'bell_topics' -> 0, 'sync_topics', v_out -> 'sync_topics')
    || case when v_peer like 'u:%' then jsonb_build_object('bell_topics', v_out -> 'bell_topics', 'fanout', jsonb_array_length(v_out -> 'bell_topics')) else '{}'::jsonb end;
end;
$function$;

create or replace function relay.pair_sent_mark(p_node text, p_id uuid, p_client_id uuid, p_voice boolean) returns void
 language sql security definer set search_path to ''
as $function$
  update relay.room_messages m set client_id = coalesce(m.client_id, p_client_id), voice = m.voice or p_voice
    from relay.dm_legacy_ids l where l.legacy_id = p_id and m.room_id = l.room_id and m.seq = l.seq and m.from_node = p_node
$function$;

create or replace function relay.pair_peer(p_node text, p_id uuid) returns text
 language sql stable security definer set search_path to ''
as $function$
  select k.identity from relay.dm_legacy_ids l
    join relay.room_messages m on m.room_id = l.room_id and m.seq = l.seq
    join relay.room_members k on k.room_id = m.room_id and k.identity <> m.from_identity
   where l.legacy_id = p_id and m.from_node = p_node
$function$;

create or replace function relay.dm_screen(p_node text, p_fresh boolean) returns text
 language sql stable security definer set search_path to ''
as $function$
  select case when n.kind = 'web' then 'web' else a.window_name end
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id and t.owner_user = n.owner_user
    left join lateral (select p.window_name, p.updated_at from relay.asn_presence p where p.node = n.id and p.kind is null order by p.updated_at desc, p.window_name limit 1) a on true
   where n.id = p_node and n.status = 'active' and coalesce(n.kind, '') <> 'cloud' and n.created_via is distinct from 'cloud-invite'
     and (n.kind = 'web' or not p_fresh or a.updated_at > now() - case when n.platform in ('android', 'ios') then interval '30 days' else relay.online_window() end)
$function$;

create or replace function relay.partner_last_name(p_partner_id text) returns text
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(p.current_name, (select x.name from relay.partner_names x where x.partner_id = p.partner_id order by x.renamed_at desc, x.name limit 1))
    from relay.partners p where p.partner_id = p_partner_id
$function$;

create or replace function relay.pair_desk_ids(p_node text, p_label text, p_partner_id text) returns table (identity text, desk text)
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_desk text := coalesce(relay.partner_name_on(p_node, p_partner_id), p_label);
  v_id text := case when p_partner_id is not null then 'p:' || p_partner_id when p_label is not null then relay.dm_identity(p_node, p_label, null) end;
begin
  if v_id is not null then
    return query select i.v, v_desk from unnest(array[v_id, 'n:' || p_node || '/' || v_desk]) with ordinality i(v, o)
      where i.v is not null and (i.o = 1 or i.v <> v_id) and (i.v not like 'u:%' or v_desk = relay.dm_screen(p_node, false));
  else
    return query select 'p:' || p.partner_id, relay.partner_last_name(p.partner_id) from relay.partners p where p.node = p_node
      union all select 'u:' || n.owner_user::text, s.w from relay.nodes n cross join lateral (select relay.dm_screen(p_node, true)) s(w) where n.id = p_node and s.w is not null;
  end if;
end;
$function$;

create or replace function relay.pair_desks(p_node text, p_label text, p_partner_id text) returns table (room_id text, last_seq bigint, identity text, desk text)
 language sql stable security definer set search_path to ''
as $function$
  with me as materialized (select i.identity, i.desk from relay.pair_desk_ids(p_node, p_label, p_partner_id) i),
  at_node as (
    select r.id, r.last_seq, r.tenant_id, r.archived_at, me.identity, me.desk from me join relay.rooms r on r.kind = 'pair' and r.pair_a = me.identity
    union all
    select r.id, r.last_seq, r.tenant_id, r.archived_at, me.identity, me.desk from me join relay.rooms r on r.kind = 'pair' and r.pair_b = me.identity
    union all
    select r.id, r.last_seq, r.tenant_id, r.archived_at, r.pair_a, nullif(substr(r.pair_a, char_length(p_node) + 4), '') from relay.rooms r
     where r.kind = 'pair' and p_label is null and p_partner_id is null
       and (r.pair_a = 'n:' || p_node or (r.pair_a > 'n:' || p_node || '/' and r.pair_a < 'n:' || p_node || '0'))
    union all
    select r.id, r.last_seq, r.tenant_id, r.archived_at, r.pair_b, nullif(substr(r.pair_b, char_length(p_node) + 4), '') from relay.rooms r
     where r.kind = 'pair' and p_label is null and p_partner_id is null
       and (r.pair_b = 'n:' || p_node or (r.pair_b > 'n:' || p_node || '/' and r.pair_b < 'n:' || p_node || '0'))
  )
  select a.id, a.last_seq, a.identity, a.desk from at_node a where a.archived_at is null and a.tenant_id = relay.node_tenant(p_node)
$function$;

create or replace function relay.pair_done(p_room text, p_identity text, p_node text, p_seq bigint, p_at timestamptz) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select p_seq <= c.acked_seq or p_seq <@ c.acked_ahead from relay.room_cursors c where c.room_id = p_room and c.identity = p_identity and c.node = p_node),
    case when p_identity like 'u:%' then p_at <= (select n.created_at from relay.nodes n where n.id = p_node)
         else (select bool_or(p_seq <= c.acked_seq or p_seq <@ c.acked_ahead) from relay.room_cursors c where c.room_id = p_room and c.identity = p_identity) end,
    false)
$function$;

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
              else (m.kind is null or m.kind not like 'sys:%') and coalesce(m.to_agent, '') <> all (coalesce(p_exclude, '{}')) end
     and (l.room_id is null or t.from_kind = 'system'
          or (relay.dm_identity_has_node(k.identity, p_node) and not relay.pair_done(l.room_id, k.identity, p_node, l.seq, t.at)))
  union all
  select m.at, m.legacy_id, false, m.room_id, m.seq, d.identity, d.desk
    from relay.pair_desks(p_node, p_label, p_partner_id) d
    left join relay.room_cursors c on c.room_id = d.room_id and c.identity = d.identity and c.node = p_node
    cross join lateral (select x.* from relay.room_messages x where x.room_id = d.room_id and x.seq > coalesce(c.acked_seq, 0) offset 0) m
   where d.last_seq > coalesce(c.acked_seq, 0) and coalesce(d.desk, '') <> all (coalesce(p_exclude, '{}')) and m.legacy_id is not null and m.from_identity is distinct from d.identity
     and case when m.from_kind is distinct from 'system' then not (m.seq <@ coalesce(c.acked_ahead, '{}'))
              else d.identity like 'u:%' and coalesce(p_label, p_partner_id) is not null and m.seq > coalesce(c.delivered_seq, 0) end
     and (c.room_id is not null or not relay.pair_done(m.room_id, d.identity, p_node, m.seq, m.at))
     and not exists (select 1 from relay.dm_legacy_ids l join relay.messages o on o.id = l.legacy_id where l.room_id = m.room_id and l.seq = m.seq and o.to_node = p_node)
$function$;

create or replace function relay.pair_seat(p_identity text, p_node text, out node text, out label text)
 language sql stable security definer set search_path to ''
as $function$
  select case when p_identity like 'n:%' then split_part(substr(p_identity, 3), '/', 1) else coalesce(p.node, p_node) end,
         case left(p_identity, 2)
           when 'u:' then public.asn_person_alias(substr(p_identity, 3)::uuid)
           when 'p:' then relay.partner_last_name(p.partner_id)
           else nullif(substr(p_identity, char_length(split_part(p_identity, '/', 1)) + 2), '') end
    from (select 1) one left join relay.partners p on p_identity like 'p:%' and p.partner_id = substr(p_identity, 3)
$function$;

create or replace function relay.pair_reply_ref(m relay.room_messages) returns uuid
 language sql stable security definer set search_path to ''
as $function$
  select coalesce((select q.legacy_id from relay.room_messages q where q.room_id = (m).room_id and q.seq = (m).reply_to_seq), (m).reply_to_legacy)
$function$;

create or replace function relay.pair_kind(m relay.room_messages) returns text
 language sql immutable set search_path to ''
as $function$
  select case when (m).from_kind = 'system' then case when (m).sys_topic like 'sys:%' then (m).sys_topic else 'sys:pair_note' end end
$function$;

create or replace function relay.node_is_owners(p_node text) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce((select n.owner_user = t.owner_user from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = p_node), false)
$function$;

create or replace function relay.pair_letter(m relay.room_messages, p_identity text, p_node text, p_desk text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
      'id', (m).legacy_id, 'from_node', s.node, 'from_agent', s.label, 'to_node', p_node, 'to_agent', p_desk, 'body', (m).body,
      'to_partner_id', case when p_identity like 'p:%' then substr(p_identity, 3) end,
      'from_partner_id', case when (m).from_identity like 'p:%' then substr((m).from_identity, 3) end, 'about_partner_id', (m).about_partner_id,
      'reply_to', relay.pair_reply_ref(m), 'created_at', (m).at, 'expects_reply', (m).expects_reply,
      'fanout_id', case when p_identity like 'u:%' then (m).legacy_id end, 'voice', (m).voice, 'kind', relay.pair_kind(m), 'from_owner', relay.node_is_owners(s.node),
      'sender_display', case when (m).owner_signed or p_identity like 'u:%' or (m).from_identity like 'u:%'
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = f.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud' else (select r.engine from relay.roster r where r.node = s.node and r.name = s.label) end,
      'trust', case when (m).owner_signed then 'owner' else 'member' end, 'room', (m).room_id, 'seq', (m).seq)
    from relay.pair_seat((m).from_identity, (m).from_node) s left join relay.nodes f on f.id = s.node
$function$;

create or replace function relay.stored_letter(m relay.messages) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
      'id', (m).id, 'from_node', relay.person_view_node((m).tenant_id, (m).from_node, (m).from_agent, (m).person_user), 'from_agent', (m).from_agent,
      'to_node', (m).to_node, 'to_agent', (m).to_agent, 'body', (m).body,
      'to_partner_id', (m).to_partner_id, 'from_partner_id', (m).from_partner_id, 'about_partner_id', (m).about_partner_id,
      'reply_to', (m).reply_to, 'created_at', (m).created_at, 'expects_reply', (m).expects_reply,
      'fanout_id', (m).fanout_id, 'voice', (m).voice, 'kind', (m).kind, 'from_owner', relay.node_is_owners((m).from_node),
      'sender_display', case when (m).owner_signed or (m).person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = (m).tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud' else (select r.engine from relay.roster r where r.node = (m).from_node and r.name = (m).from_agent) end,
      'trust', case when (m).owner_signed then 'owner' else 'member' end)
    || coalesce((select jsonb_build_object('room', l.room_id, 'seq', l.seq) from relay.dm_legacy_ids l where l.legacy_id = (m).id), '{}'::jsonb)
    from relay.nodes f where f.id = (m).from_node
$function$;

create or replace function relay.dm_letters(p_picked jsonb, p_node text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(case when w.stored then relay.stored_letter(o) else relay.pair_letter(t, w.identity, p_node, w.desk) end order by w.at, w.id), '[]'::jsonb)
    from jsonb_to_recordset(p_picked) w(at timestamptz, id uuid, stored boolean, room_id text, seq bigint, identity text, desk text)
    left join relay.messages o on w.stored and o.id = w.id
    left join relay.room_messages t on not w.stored and t.room_id = w.room_id and t.seq = w.seq
$function$;

create or replace function relay.dm_inbox(
  p_node text, p_label text, p_partner_id text, p_exclude text[], p_after_at timestamptz default null, p_after_id uuid default null, p_limit integer default 50
) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_picked jsonb;
  r record;
begin
  select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) into v_picked
    from (select w.* from relay.dm_waiting(p_node, p_label, p_partner_id, p_exclude) w
           where p_after_at is null or (w.at, w.id) > (p_after_at, p_after_id)
           order by w.at, w.id limit least(greatest(coalesce(p_limit, 50), 1), 50)) s;
  update relay.messages set delivered_at = now()
   where delivered_at is null and id in (select x.id from jsonb_to_recordset(v_picked) x(id uuid, stored boolean) where x.stored);
  for r in
    select d.room_id, d.identity, max(x.seq) as top
      from relay.pair_desks(p_node, p_label, p_partner_id) d
      left join relay.room_cursors c on c.room_id = d.room_id and c.identity = d.identity and c.node = p_node
      left join jsonb_to_recordset(v_picked) x(room_id text, seq bigint, identity text) on x.room_id = d.room_id and x.identity = d.identity
     where d.last_seq > coalesce(c.acked_seq, 0) and coalesce(d.desk, '') <> all (coalesce(p_exclude, '{}'))
     group by d.room_id, d.identity order by d.room_id, d.identity
  loop
    perform relay.pair_cursor(r.room_id, r.identity, p_node);
    perform relay.pair_cursor_put(r.room_id, r.identity, p_node, null, r.top);
  end loop;
  return relay.dm_letters(v_picked, p_node);
end;
$function$;

create or replace function relay.dm_peek(p_node text, p_label text, p_partner_id text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  with w as materialized (select * from relay.dm_waiting(p_node, p_label, p_partner_id, null))
  select jsonb_build_object('count', (select count(*) from w), 'messages', (
    select coalesce(jsonb_agg(jsonb_build_object('id', j -> 'id', 'from_node', j -> 'from_node', 'from_agent', j -> 'from_agent',
        'to_partner_id', j -> 'to_partner_id', 'from_partner_id', j -> 'from_partner_id', 'created_at', j -> 'created_at',
        'body', left(j ->> 'body', 200), 'kind', j -> 'kind', 'from_owner', j -> 'from_owner') order by o), '[]'::jsonb)
      from jsonb_array_elements(relay.dm_letters((select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from (select * from w order by w.at, w.id limit 50) s), p_node)) with ordinality e(j, o)))
$function$;

create or replace function relay.dm_ack(p_node text, p_label text, p_partner_id text, p_ids uuid[]) returns integer
 language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  v_n integer := 0;
  v_acked bigint;
begin
  for r in
    select l.room_id, k.identity, range_agg(int8range(l.seq, l.seq, '[]')) as done,
           array_agg(l.legacy_id) as ids
      from relay.dm_legacy_ids l
      join relay.room_messages t on t.room_id = l.room_id and t.seq = l.seq
      join relay.rooms q on q.id = l.room_id and q.kind = 'pair' and q.archived_at is null and q.tenant_id = relay.node_tenant(p_node)
      join relay.room_members k on k.room_id = l.room_id and k.identity <> t.from_identity
     where l.legacy_id = any(p_ids) and relay.dm_identity_has_node(k.identity, p_node)
       and (coalesce(p_label, p_partner_id) is null or k.identity in (
         select 'p:' || p_partner_id union all select relay.dm_identity(p_node, p_label, null) where p_partner_id is null
         union all select 'n:' || p_node || '/' || coalesce(relay.partner_name_on(p_node, p_partner_id), p_label)))
     group by l.room_id, k.identity order by l.room_id, k.identity
  loop
    perform relay.pair_cursor(r.room_id, r.identity, p_node);
    v_n := v_n + (select count(*) from relay.dm_legacy_ids l join relay.room_messages t on t.room_id = l.room_id and t.seq = l.seq
                   where l.legacy_id = any(r.ids) and not relay.pair_done(l.room_id, r.identity, p_node, l.seq, t.at)
                     and not exists (select 1 from relay.messages o where o.id = l.legacy_id and o.to_node = p_node and o.acked_at = now()));
    v_acked := (relay.pair_cursor_put(r.room_id, r.identity, p_node, r.done, null)).acked_seq;
    if r.identity not like 'u:%' then
      perform relay.pair_mark_read(r.room_id, r.identity, v_acked);
    end if;
  end loop;
  return case when relay.dm_rooms_on_node(p_node) then v_n else 0 end;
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
          'n:' || p_to_node || coalesce('/' || nullif(p_to_label, ''), '')]) u(v) where u.v is not null) o
        join relay.rooms r on r.kind = 'pair' and r.archived_at is null
          and r.pair_a = least(i.me collate "C", o.v collate "C") and r.pair_b = greatest(i.me collate "C", o.v collate "C")
        join relay.room_messages m on m.room_id = r.id and m.legacy_id is not null
       where m.at > now() - interval '90 days' and (p_before is null or m.at < p_before)
       order by m.at desc, m.legacy_id limit p_limit
    ) x cross join lateral (select relay.pair_status((x.m).room_id, (x.m).seq, (x.m).from_identity) as j) z
$function$;

create or replace function relay.pair_note(p_node text, p_partner_id text, p_owner uuid, p_code text, p_body text) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := 'p:' || p_partner_id;
  v_room text;
  v_seq bigint;
  v_id uuid := gen_random_uuid();
begin
  if not relay.dm_rooms_on_node(p_node) then
    return null;
  end if;
  v_room := relay.pair_room(v_me, 'u:' || p_owner::text, relay.node_tenant(p_node), p_owner);
  if v_room is null then
    return null;
  end if;
  v_seq := relay.room_append(v_room, relay.pair_member_key(v_me), 'member', p_body, '{}'::text[], 'system', false, null);
  update relay.room_messages set from_identity = v_me, from_node = p_node, sys_topic = 'sys:' || p_code, legacy_id = v_id where room_id = v_room and seq = v_seq;
  insert into relay.dm_legacy_ids (legacy_id, room_id, seq) values (v_id, v_room, v_seq);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', to_jsonb(relay.pair_wake_bells('u:' || p_owner::text)));
end;
$function$;

do $grants$
declare
  f record;
begin
  for f in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname = 'relay' and p.proname in ('dm_recent', 'dm_sent', 'dm_seat_known', 'pair_put', 'pair_status', 'dm_replied', 'pair_send', 'pair_sent_mark', 'pair_peer',
                     'dm_screen', 'partner_last_name', 'pair_desk_ids', 'pair_desks', 'pair_done', 'dm_waiting', 'pair_seat', 'pair_reply_ref', 'pair_kind', 'node_is_owners',
                     'pair_letter', 'stored_letter', 'dm_letters', 'dm_inbox', 'dm_peek', 'dm_ack', 'pair_history', 'pair_note'))
               or (n.nspname = 'public' and p.proname = 'asn_relay_pair_post') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end
$grants$;

commit;
