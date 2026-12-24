begin;

create or replace function relay.dm_seat(p_identity text, out node text, out window_name text)
 language plpgsql stable security definer set search_path to ''
as $function$
begin
  if p_identity like 'p:%' then
    select p.node, p.current_name into node, window_name from relay.partners p where p.partner_id = substr(p_identity, 3);
  elsif p_identity like 'n:%' then
    node := split_part(substr(p_identity, 3), '/', 1);
    window_name := nullif(substr(p_identity, 4 + char_length(node)), '');
  end if;
end;
$function$;

create or replace function relay.dm_seats(p_identity text) returns setof text
 language sql stable security definer set search_path to ''
as $function$
  select unnest(relay.dm_nodes(p_identity))
  union
  select n.id from relay.partners p join relay.nodes n on n.id = p.node where p_identity like 'p:%' and p.partner_id = substr(p_identity, 3);
$function$;

create or replace function relay.dm_letter_ends(p_id uuid) returns text[]
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  m relay.messages%rowtype;
  v_from text;
  v_to text;
begin
  select * into m from relay.messages where id = p_id;
  if m.person_user is not null then
    if m.from_agent = public.asn_person_alias(m.person_user) then
      v_from := relay.dm_identity(null, null, m.person_user);
    else
      v_to := relay.dm_identity(null, null, m.person_user);
    end if;
  end if;
  if v_from is null and relay.dm_identity_ok('p:' || m.from_partner_id) then
    v_from := 'p:' || m.from_partner_id;
  end if;
  if v_to is null and relay.dm_identity_ok('p:' || m.to_partner_id) then
    v_to := 'p:' || m.to_partner_id;
  end if;
  return array[coalesce(v_from, relay.dm_identity(m.from_node, m.from_agent, null)),
               coalesce(v_to, relay.dm_identity(m.to_node, m.to_agent, null))];
end;
$function$;

create or replace function relay.dm_identity_now(p_identity text) returns text
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v record;
  v_heir text;
begin
  if p_identity like 'n:%' then
    v := relay.dm_seat(p_identity);
    return coalesce(relay.dm_identity(v.node, v.window_name, null), p_identity);
  end if;
  if p_identity like 'p:%' and not exists (select 1 from relay.partners p where p.partner_id = substr(p_identity, 3)) then
    select h.partner_id into v_heir from relay.partner_handovers h
     where h.replaced_id = substr(p_identity, 3) and h.partner_id <> h.replaced_id limit 1;
    if v_heir is not null then
      return 'p:' || v_heir;
    end if;
  end if;
  return p_identity;
end;
$function$;

create or replace function relay.dm_ever_on(p_user uuid) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select relay.dm_rooms_on(p_user) or exists (
    select 1 from relay.account_events e where e.user_id = p_user and e.event = 'dm_rooms_set' and e.detail ->> 'value' = 'true');
$function$;

create or replace function relay.dm_import_cursor(p_room text, p_identity text, p_node text, p_done int8multirange, p_delivered bigint, p_delivered_at timestamptz, p_acked_at timestamptz) returns void
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_delivered_at timestamptz;
  v_acked_at timestamptz;
begin
  select max(k.delivered_at), max(k.acked_at) into v_delivered_at, v_acked_at
    from relay.room_cursors k
   where k.room_id = p_room and k.identity = p_identity
     and (k.node = p_node or (p_identity not like 'u:%' and not exists (
       select 1 from relay.room_cursors s where s.room_id = p_room and s.identity = p_identity and s.node = p_node)));
  perform relay.pair_cursor(p_room, p_identity, p_node);
  perform relay.pair_cursor_put(p_room, p_identity, p_node, p_done, p_delivered);
  v_delivered_at := greatest(v_delivered_at, p_delivered_at, p_acked_at);
  v_acked_at := greatest(v_acked_at, p_acked_at);
  update relay.room_cursors k set delivered_at = v_delivered_at, acked_at = v_acked_at
   where k.room_id = p_room and k.identity = p_identity and k.node = p_node
     and (k.delivered_at, k.acked_at) is distinct from (v_delivered_at, v_acked_at);
end;
$function$;

create or replace function relay.dm_sync_marks(p_room text, p_from bigint) returns void
 language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  o record;
  v_read_at timestamptz;
  v_until timestamptz;
  v_seq bigint;
begin
  for r in
    select rm.identity, s.node,
           coalesce((select greatest(c.acked_seq, p_from) from relay.room_cursors c where c.room_id = p_room and c.identity = rm.identity and c.node = s.node), 0) as known
      from relay.room_members rm cross join lateral relay.dm_seats(rm.identity) s(node)
     where rm.room_id = p_room and rm.identity is not null
     order by rm.identity, s.node
  loop
    select range_agg(int8range(x.seq, x.seq + 1)) filter (where not x.pending) as done,
           max(x.seq) filter (where x.delivered_at is not null) as delivered,
           max(x.delivered_at) as delivered_at, max(x.acked_at) as acked_at
      into o
      from (
        select t.seq,
               t.from_identity is distinct from r.identity and t.from_kind is distinct from 'system'
                 and count(*) filter (where m.to_node = r.node) > 0
                 and count(*) filter (where m.to_node = r.node and m.acked_at is not null) = 0 as pending,
               max(coalesce(m.delivered_at, m.acked_at)) filter (where m.to_node = r.node and t.from_identity is distinct from r.identity) as delivered_at,
               max(m.acked_at) filter (where m.to_node = r.node and t.from_identity is distinct from r.identity) as acked_at
          from relay.room_messages t
          join relay.dm_legacy_ids l on l.room_id = t.room_id and l.seq = t.seq
          join relay.messages m on m.id = l.legacy_id
         where t.room_id = p_room and t.seq > r.known
         group by t.room_id, t.seq
      ) x;
    perform relay.dm_import_cursor(p_room, r.identity, r.node, o.done, o.delivered, o.delivered_at, o.acked_at);
  end loop;

  for r in
    select rm.member, rm.identity, rm.read_seq, x.identity as other
      from relay.room_members rm left join relay.room_members x on x.room_id = rm.room_id and x.identity <> rm.identity
     where rm.room_id = p_room and rm.identity is not null
  loop
    if r.identity like 'u:%' then
      select max(k.read_at) into v_read_at from relay.read_marks k
       where k.user_id = substr(r.identity, 3)::uuid
         and (k.key = case when r.other like 'p:%' then substr(r.other, 3) else r.other end
              or k.key = (select 'n:' || s.node || '/' || s.window_name from relay.dm_seat(r.other) s));
      v_until := coalesce(v_read_at, case when relay.dm_ever_on(substr(r.identity, 3)::uuid) then (
        select min(e.at) from relay.account_events e
         where e.user_id = substr(r.identity, 3)::uuid and e.event = 'dm_rooms_set' and e.detail ->> 'value' = 'true') else 'infinity' end);
      continue when v_until is null;
      select coalesce(
        (select m.seq - 1 from relay.room_messages m
          where m.room_id = p_room and m.seq > r.read_seq and m.from_identity is distinct from r.identity
            and m.from_kind is distinct from 'system' and date_trunc('milliseconds', m.at) > v_until
          order by m.seq limit 1),
        (select g.last_seq from relay.rooms g where g.id = p_room)) into v_seq;
    else
      select max(c.acked_seq), max(c.acked_at) into v_seq, v_read_at from relay.room_cursors c where c.room_id = p_room and c.identity = r.identity;
    end if;
    update relay.room_members rm set read_seq = v_seq,
           read_at = coalesce(greatest(rm.read_at, v_read_at), case when r.identity not like 'u:%' then now() end)
     where rm.room_id = p_room and rm.member = r.member and rm.read_seq < v_seq;
  end loop;
end;
$function$;

create or replace function relay.dm_fill_replies(p_room text, p_after bigint) returns void
 language sql security definer set search_path to ''
as $function$
  update relay.room_messages t set reply_to_seq = x.seq
    from (select l.seq as at_seq, min(o.seq) as seq
            from relay.dm_legacy_ids l
            join relay.messages m on m.id = l.legacy_id and m.reply_to is not null
            join relay.dm_legacy_ids o on o.legacy_id = m.reply_to and o.room_id = l.room_id
           where l.room_id = p_room and l.seq > p_after
           group by l.seq) x
   where t.room_id = p_room and t.seq = x.at_seq and t.reply_to_seq is null;
$function$;

create or replace function relay.dm_resequence(p_room text) returns void
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_old bigint[];
  v_new bigint[];
  c record;
  v_done int8multirange;
  v_delivered bigint;
begin
  select array_agg(s.seq order by s.seq), array_agg(s.pos order by s.seq) into v_old, v_new
    from (select m.seq, row_number() over (order by m.at, m.seq) as pos from relay.room_messages m where m.room_id = p_room) s;
  if v_old is null or v_old = v_new then
    return;
  end if;
  update relay.room_messages m set seq = -u.b from unnest(v_old, v_new) u(a, b) where m.room_id = p_room and m.seq = u.a and u.a <> u.b;
  update relay.room_messages m set seq = -m.seq where m.room_id = p_room and m.seq < 0;
  update relay.room_messages m set reply_to_seq = (select u.b from unnest(v_old, v_new) u(a, b) where u.a = m.reply_to_seq)
   where m.room_id = p_room and m.reply_to_seq is not null;
  update relay.attachments a set room_seq = u.b from unnest(v_old, v_new) u(a, b) where a.room_id = p_room and a.room_seq = u.a and u.a <> u.b;
  update relay.rooms r set last_seq = cardinality(v_old) where r.id = p_room;
  for c in select * from relay.room_cursors k where k.room_id = p_room for update loop
    select range_agg(int8range(u.b, u.b + 1)) filter (where u.a <= c.acked_seq or u.a <@ c.acked_ahead), max(u.b) filter (where u.a <= c.delivered_seq)
      into v_done, v_delivered from unnest(v_old, v_new) u(a, b);
    update relay.room_cursors k set acked_seq = 0, acked_ahead = '{}', delivered_seq = 0
     where k.room_id = p_room and k.identity = c.identity and k.node = c.node;
    perform relay.dm_import_cursor(p_room, c.identity, c.node, v_done, v_delivered, null, null);
  end loop;
  update relay.room_members rm
     set read_seq = coalesce((select min(u.b) - 1 from unnest(v_old, v_new) u(a, b) join relay.room_messages m on m.room_id = p_room and m.seq = u.b
                               where u.a > rm.read_seq and m.from_identity is distinct from rm.identity and m.from_kind is distinct from 'system'), cardinality(v_old))
   where rm.room_id = p_room;
end;
$function$;

create or replace function relay.dm_copy_batch(p_user uuid, p_days integer, p_limit integer, p_after jsonb) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  v_t uuid := relay.user_tenant(p_user);
  v_at timestamptz := (p_after ->> 'at')::timestamptz;
  v_id uuid := (p_after ->> 'id')::uuid;
  v_since timestamptz := greatest(now() - make_interval(days => p_days), v_at);
  v_ids uuid[];
  v_from text[];
  v_to text[];
  v_rooms text[] := '{}';
  v_was bigint[] := '{}';
  v_known int;
  v_copied int;
  v_next jsonb;
  r record;
begin
  select array_agg(s.id order by s.created_at, s.id), array_agg(s.ends[1] order by s.created_at, s.id), array_agg(s.ends[2] order by s.created_at, s.id),
         (array_agg(jsonb_build_object('at', s.created_at, 'id', s.id) order by s.created_at desc, s.id desc))[1]
    into v_ids, v_from, v_to, v_next
    from (
      select h.id, h.created_at, relay.dm_letter_ends(h.id) as ends
        from relay.nodes n cross join lateral (
          select m.id, m.created_at from relay.messages m
           where m.from_node = n.id and m.tenant_id = v_t and m.created_at >= v_since
             and (v_at is null or (m.created_at, m.id) > (v_at, v_id))
             and (m.kind is null or m.kind like 'sys:%')
             and (m.fanout_id is null or m.fanout_id = m.id or not exists (
               select 1 from relay.messages o where o.id = m.fanout_id or (o.fanout_id = m.fanout_id and o.id < m.id)))
             and not exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id)
           order by m.created_at, m.id limit p_limit) h
       where n.tenant_id = v_t
       order by h.created_at, h.id limit p_limit
    ) s;

  for r in
    select distinct least(u.f collate "C", u.t collate "C") as a, greatest(u.f collate "C", u.t collate "C") as b
      from unnest(v_from, v_to) u(f, t) where u.f <> u.t order by 1, 2
  loop
    v_rooms := v_rooms || relay.pair_room(r.a, r.b, v_t, p_user);
  end loop;
  for r in select g.id, g.last_seq from relay.rooms g where g.id = any(v_rooms) order by g.id for update loop
    v_was := v_was || r.last_seq;
  end loop;
  select coalesce(array_agg(x order by x), '{}') into v_rooms from unnest(v_rooms) x where x is not null;

  insert into relay.dm_legacy_ids (legacy_id, room_id, seq)
    select m.id, t.room_id, t.seq
      from unnest(v_ids) u(id) join relay.messages o on o.id = u.id
      join relay.room_messages t on t.from_node = o.from_node and t.client_id = o.client_id and t.room_id = any(v_rooms)
      join relay.messages m on m.id = o.id or m.fanout_id = coalesce(o.fanout_id, o.id)
    on conflict do nothing;
  get diagnostics v_known = row_count;

  with put as (
    insert into relay.room_messages (room_id, seq, from_member, trust, body, at, from_user, from_kind, sys_topic,
        from_identity, from_node, owner_signed, expects_reply, client_id, voice, forwarded_from, about_partner_id, legacy_id)
      select g.id, g.last_seq + row_number() over (partition by g.id order by u.ord), rm.member,
             case when m.owner_signed then 'owner' else 'member' end, m.body, m.created_at,
             case when u.f like 'u:%' then substr(u.f, 3)::uuid end,
             case when m.kind is not null then 'system' when u.f like 'u:%' then 'human' else 'ai' end, m.kind,
             u.f, m.from_node, m.owner_signed, m.expects_reply,
             case when not exists (select 1 from relay.room_messages z where z.from_node = m.from_node and z.client_id = m.client_id) then m.client_id end,
             m.voice, m.forwarded_from, m.about_partner_id, coalesce(m.fanout_id, m.id)
        from unnest(v_ids, v_from, v_to) with ordinality u(id, f, t, ord)
        join relay.messages m on m.id = u.id
        join relay.rooms g on g.id = any(v_rooms) and g.pair_a = least(u.f collate "C", u.t collate "C") and g.pair_b = greatest(u.f collate "C", u.t collate "C")
        join relay.room_members rm on rm.room_id = g.id and rm.identity = u.f
       where u.f <> u.t and not exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = u.id)
      returning room_id, seq, legacy_id
  ), note as (
    insert into relay.dm_legacy_ids (legacy_id, room_id, seq)
      select m.id, put.room_id, put.seq from put join relay.messages m on m.id = put.legacy_id or m.fanout_id = put.legacy_id
  )
  select count(*) into v_copied from put;

  for r in select u.id, u.was from unnest(v_rooms, v_was) u(id, was) order by u.id loop
    update relay.rooms g set last_seq = greatest(g.last_seq, coalesce((select max(m.seq) from relay.room_messages m where m.room_id = r.id), 0)) where g.id = r.id;
    perform relay.dm_fill_replies(r.id, r.was);
    if r.was > 0 and not relay.dm_ever_on(p_user)
       and (select min(m.at) from relay.room_messages m where m.room_id = r.id and m.seq > r.was)
         < (select max(m.at) from relay.room_messages m where m.room_id = r.id and m.seq <= r.was) then
      perform relay.dm_resequence(r.id);
      r.was := 0;
    end if;
    perform relay.dm_sync_marks(r.id, r.was);
  end loop;
  return jsonb_build_object('scanned', coalesce(cardinality(v_ids), 0), 'copied', v_copied, 'known', v_known,
    'after', case when cardinality(v_ids) >= p_limit then v_next end);
end;
$function$;

create or replace function relay.dm_marks_batch(p_user uuid, p_limit integer, p_after jsonb) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  r record;
  v_n int := 0;
  v_last text;
begin
  for r in
    select g.id from relay.rooms g
     where g.tenant_id = relay.user_tenant(p_user) and g.kind = 'pair' and g.id > coalesce(p_after ->> 'room', '')
     order by g.id limit p_limit
  loop
    perform relay.dm_sync_marks(r.id, 0);
    v_n := v_n + 1;
    v_last := r.id;
  end loop;
  return jsonb_build_object('rooms', v_n, 'after', case when v_n >= p_limit then jsonb_build_object('room', v_last) end);
end;
$function$;

create or replace function relay.dm_adopt(p_user uuid, p_from text, p_to text) returns integer
 language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  v_others text[] := '{}';
  v_n int;
begin
  for r in select g.id, case when g.pair_a = p_from then g.pair_b else g.pair_a end as other
             from relay.rooms g where g.kind = 'pair' and (g.pair_a = p_from or g.pair_b = p_from) order by g.id loop
    v_others := v_others || r.other;
    perform relay.dm_sync_marks(r.id, 0);
  end loop;
  v_n := relay.pair_reident(p_from, p_to);
  for r in select g.id from relay.rooms g
            where g.kind = 'pair' and ((g.pair_a = p_to and g.pair_b = any(v_others)) or (g.pair_b = p_to and g.pair_a = any(v_others))) order by g.id loop
    if p_to like 'u:%' then
      update relay.room_members rm set user_id = substr(p_to, 3)::uuid where rm.room_id = r.id and rm.identity = p_to and rm.user_id is null;
      update relay.room_messages m set from_user = substr(p_to, 3)::uuid, from_kind = 'human' where m.room_id = r.id and m.from_identity = p_to and m.from_kind = 'ai';
    end if;
    if not relay.dm_ever_on(p_user) then
      perform relay.dm_resequence(r.id);
    end if;
    perform relay.dm_fill_replies(r.id, 0);
    perform relay.dm_sync_marks(r.id, 0);
  end loop;
  return v_n;
end;
$function$;

create or replace function relay.dm_merge_batch(p_user uuid, p_limit integer) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  r record;
  v_n int := 0;
  v_merged int := 0;
begin
  for r in
    select distinct x.was, x.now
      from (select e.was, relay.dm_identity_now(e.was) as now, e.other, g.archived_at
              from relay.rooms g cross join lateral (values (g.pair_a, g.pair_b), (g.pair_b, g.pair_a)) e(was, other)
             where g.tenant_id = relay.user_tenant(p_user) and g.kind = 'pair') x
     where x.now <> x.was and (x.now <> x.other or x.archived_at is null)
     order by x.was limit p_limit
  loop
    v_merged := v_merged + relay.dm_adopt(p_user, r.was, r.now);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('merged', v_merged, 'after', case when v_n >= p_limit then '{}'::jsonb end);
end;
$function$;

create or replace function relay.dm_attachments_batch(p_user uuid, p_limit integer) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  v_t uuid := relay.user_tenant(p_user);
  v_n int;
begin
  if relay.dm_rooms_on(p_user) then
    with due as (
      select a.id, l.room_id, l.seq from relay.attachments a join relay.dm_legacy_ids l on l.legacy_id = a.message_id
       where a.tenant_id = v_t order by a.id limit p_limit for update of a skip locked)
    update relay.attachments a set message_id = null, room_id = due.room_id, room_seq = due.seq from due where a.id = due.id;
  else
    with due as (
      select a.id, m.id as message_id
        from relay.attachments a join relay.rooms g on g.id = a.room_id and g.kind = 'pair'
        join relay.room_messages t on t.room_id = a.room_id and t.seq = a.room_seq
        join relay.messages m on m.id = t.legacy_id
       where a.tenant_id = v_t order by a.id limit p_limit for update of a skip locked)
    update relay.attachments a set message_id = due.message_id, room_id = null, room_seq = null from due where a.id = due.id;
  end if;
  get diagnostics v_n = row_count;
  return jsonb_build_object('attachments', v_n, 'after', case when v_n >= p_limit then '{}'::jsonb end);
end;
$function$;

create or replace function relay.dm_covered(p_room text, p_identity text, p_node text, p_seq bigint, p_at timestamptz) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select bool_or(p_seq <= c.acked_seq or p_seq <@ c.acked_ahead) from relay.room_cursors c
      where c.room_id = p_room and c.identity = p_identity and (c.node = p_node or p_identity not like 'u:%')),
    p_identity like 'u:%' and p_at < (select n.created_at from relay.nodes n where n.id = p_node),
    false);
$function$;

create or replace function relay.dm_person_screens(p_user uuid, p_tenant uuid, out node text, out window_name text) returns setof record
 language sql stable security definer set search_path to ''
as $function$
  with own as (
    select n.id, n.kind, n.role, n.created_at from relay.nodes n where n.tenant_id = p_tenant and n.owner_user = p_user and n.status = 'active'
  ), seen as (
    select o.id, case when o.kind = 'web' then 'web' else s.window_name end as window_name
      from own o left join lateral (
        select a.window_name from relay.asn_presence a
         where a.node = o.id and coalesce(a.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')
         order by a.updated_at desc, a.window_name limit 1) s on true
     where o.kind = 'web' or (s.window_name is not null
       and (select n.created_via from relay.nodes n where n.id = o.id) is distinct from 'cloud-invite')
  )
  select s.id, s.window_name from seen s
  union all
  select f.id, public.asn_person_alias(p_user) from (
    select o.id from own o where not exists (select 1 from seen) and coalesce(o.kind, '') <> 'web'
     order by (o.id = (select t.character_node from relay.tenants t where t.id = p_tenant)) desc nulls last, (o.role = 'owner') desc, o.created_at, o.id limit 1) f;
$function$;

create or replace function relay.dm_return_batch(p_user uuid, p_limit integer, p_after jsonb) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  v_t uuid := relay.user_tenant(p_user);
  v_alias text := public.asn_person_alias(p_user);
  r record;
  g record;
  v_from record;
  v_head uuid;
  v_new uuid;
  v_client uuid;
  v_from_node text;
  v_first boolean;
  v_scanned int := 0;
  v_back int := 0;
  v_skipped int := 0;
  v_next jsonb;
begin
  for r in
    select m.*, coalesce(m.from_identity, q.pair_a) as sender, case when m.from_identity = q.pair_b then q.pair_a else q.pair_b end as reader
      from relay.rooms q join relay.room_messages m on m.room_id = q.id
     where q.tenant_id = v_t and q.kind = 'pair' and m.at > now() - interval '90 days'
       and (p_after is null or (m.room_id, m.seq) > (p_after ->> 'room', (p_after ->> 'seq')::bigint))
       and not exists (select 1 from relay.dm_legacy_ids l join relay.messages o on o.id = l.legacy_id where l.room_id = m.room_id and l.seq = m.seq)
     order by m.room_id, m.seq limit p_limit
  loop
    v_scanned := v_scanned + 1;
    v_next := jsonb_build_object('room', r.room_id, 'seq', r.seq);
    v_from := relay.dm_seat(r.sender);
    v_from_node := coalesce(
      (select n.id from relay.nodes n where n.id = r.from_node and n.tenant_id = v_t),
      (select n.id from relay.nodes n where n.id = v_from.node and n.tenant_id = v_t),
      case when r.sender like 'u:%' then (select s.node from relay.dm_person_screens(p_user, v_t) s order by s.node limit 1) end);
    v_client := r.client_id;
    if v_client is not null and exists (select 1 from relay.messages o where o.from_node = v_from_node and o.client_id = v_client) then
      v_client := null;
    end if;
    v_head := coalesce(r.legacy_id, gen_random_uuid());
    v_first := true;
    if v_from_node is not null then
      for g in
        select s.node, s.window_name, true as person from relay.dm_person_screens(p_user, v_t) s where r.reader = 'u:' || p_user::text
        union all
        select s.node, s.window_name, false from relay.dm_seat(r.reader) s
          join relay.nodes n on n.id = s.node and n.tenant_id = v_t where r.reader not like 'u:%'
        order by 1
      loop
        v_new := case when v_first then v_head else gen_random_uuid() end;
        insert into relay.messages (id, from_node, to_node, body, tenant_id, created_at, expects_reply, owner_signed, person_user, fanout_id,
            forwarded_from, voice, kind, client_id, about_partner_id, from_partner_id, to_partner_id, delivered_at, acked_at)
          select v_new, v_from_node, g.node, r.body, v_t, r.at, r.expects_reply, r.owner_signed,
                 case when 'u:' || p_user::text in (r.sender, r.reader) then p_user end,
                 case when g.person then v_head end, r.forwarded_from, r.voice,
                 case when r.from_kind = 'system' then coalesce(case when r.sys_topic like 'sys:%' then r.sys_topic end, 'sys:pair_note') end,
                 case when v_first then v_client end, r.about_partner_id,
                 case when r.sender like 'p:%' then substr(r.sender, 3) end,
                 case when r.reader like 'p:%' then substr(r.reader, 3) end,
                 case when z.done then coalesce(c.acked_at, now()) when c.delivered_seq >= r.seq then coalesce(c.delivered_at, now()) end,
                 case when z.done then coalesce(c.acked_at, now()) end
            from (select r.from_kind is not distinct from 'system' or relay.dm_covered(r.room_id, r.reader, g.node, r.seq, r.at) as done) z
            left join relay.room_cursors c on c.room_id = r.room_id and c.identity = r.reader and c.node = g.node;
        update relay.messages o
           set (from_agent, to_agent) = row(
             case when r.sender = 'u:' || p_user::text then v_alias else coalesce(v_from.window_name, (
               select k.from_agent from relay.room_messages h join relay.dm_legacy_ids l on l.room_id = h.room_id and l.seq = h.seq join relay.messages k on k.id = l.legacy_id
                where h.room_id = r.room_id and h.from_identity = r.sender and k.from_agent is not null order by h.seq desc limit 1)) end, g.window_name)
         where o.id = v_new;
        insert into relay.dm_legacy_ids (legacy_id, room_id, seq) values (v_new, r.room_id, r.seq) on conflict do nothing;
        v_first := false;
      end loop;
    end if;
    if v_first then
      v_skipped := v_skipped + 1;
    else
      v_back := v_back + 1;
      update relay.room_messages m set legacy_id = v_head where m.room_id = r.room_id and m.seq = r.seq and m.legacy_id is null;
    end if;
  end loop;
  return jsonb_build_object('scanned', v_scanned, 'returned', v_back, 'skipped', v_skipped, 'after', case when v_scanned >= p_limit then v_next end);
end;
$function$;

create or replace function relay.dm_return_marks_batch(p_user uuid, p_limit integer, p_after jsonb) returns jsonb
 language plpgsql security definer set search_path to '' set lock_timeout to '5s'
as $function$
declare
  r record;
  v_rooms int := 0;
  v_last text;
begin
  for r in
    select g.id, g.pair_a, g.pair_b from relay.rooms g
     where g.tenant_id = relay.user_tenant(p_user) and g.kind = 'pair' and g.id > coalesce(p_after ->> 'room', '')
     order by g.id limit p_limit
  loop
    v_rooms := v_rooms + 1;
    v_last := r.id;
    update relay.messages o set reply_to = x.legacy_id
      from (select l.legacy_id as id, q.legacy_id from relay.dm_legacy_ids l
              join relay.room_messages m on m.room_id = l.room_id and m.seq = l.seq and m.reply_to_seq is not null
              join relay.room_messages q on q.room_id = m.room_id and q.seq = m.reply_to_seq
              join relay.messages e on e.id = q.legacy_id
             where l.room_id = r.id) x
     where o.id = x.id and o.reply_to is null;
    update relay.messages o
       set acked_at = case when x.done then coalesce(x.acked_at, now()) end,
           delivered_at = coalesce(o.delivered_at, x.delivered_at, x.acked_at, now())
      from (select k.id, relay.dm_covered(r.id, e.identity, k.to_node, m.seq, m.at) as done, c.acked_at, c.delivered_at, c.delivered_seq >= m.seq as delivered
              from relay.dm_legacy_ids l
              join relay.messages k on k.id = l.legacy_id and k.acked_at is null
              join relay.room_messages m on m.room_id = l.room_id and m.seq = l.seq
              cross join lateral (select case when m.from_identity = r.pair_a then r.pair_b else r.pair_a end as identity) e
              left join relay.room_cursors c on c.room_id = r.id and c.identity = e.identity and c.node = k.to_node
             where l.room_id = r.id) x
     where o.id = x.id and (x.done or (x.delivered and o.delivered_at is null));
    insert into relay.read_marks (user_id, key, read_at)
      select substr(rm.identity, 3)::uuid, substr(y.identity, 3), max(m.at)
        from relay.room_members rm join relay.room_members y on y.room_id = rm.room_id and y.identity <> rm.identity
        join relay.room_messages m on m.room_id = rm.room_id and m.seq <= rm.read_seq and m.from_identity <> rm.identity and m.from_kind is distinct from 'system'
       where rm.room_id = r.id and rm.identity like 'u:%' and rm.read_at is not null and y.identity like 'p:%'
       group by 1, 2
      on conflict (user_id, key) do update set read_at = excluded.read_at, updated_at = now() where relay.read_marks.read_at < excluded.read_at;
  end loop;
  return jsonb_build_object('rooms', v_rooms, 'after', case when v_rooms >= p_limit then jsonb_build_object('room', v_last) end);
end;
$function$;

create or replace function relay.dm_step(p_user uuid, p_stages text[], p_days integer, p_limit integer, p_next jsonb) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_t uuid := relay.user_tenant(p_user);
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 2000);
  v_rooms int := greatest(v_limit / 10, 1);
  v_stage text := coalesce(p_next ->> 'stage', p_stages[1]);
  v_after jsonb := nullif(p_next -> 'after', 'null'::jsonb);
  v_out jsonb;
  v_next jsonb;
begin
  if v_t is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not (v_stage = any(p_stages)) or p_days < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('dm_migrate:' || v_t::text, 0)) then
    return jsonb_build_object('error', 'busy');
  end if;
  v_out := case v_stage
    when 'merge' then relay.dm_merge_batch(p_user, v_rooms)
    when 'copy' then relay.dm_copy_batch(p_user, coalesce(p_days, 90), v_limit, v_after)
    when 'marks' then relay.dm_marks_batch(p_user, v_rooms, v_after)
    when 'return' then relay.dm_return_batch(p_user, v_limit, v_after)
    when 'return_marks' then relay.dm_return_marks_batch(p_user, v_rooms, v_after)
    when 'attachments' then relay.dm_attachments_batch(p_user, v_limit)
  end;
  v_next := case when v_out -> 'after' <> 'null'::jsonb then jsonb_build_object('stage', v_stage, 'after', v_out -> 'after')
    else (select jsonb_build_object('stage', p_stages[array_position(p_stages, v_stage) + 1]) where array_position(p_stages, v_stage) < cardinality(p_stages)) end;
  return (v_out - 'after') || jsonb_build_object('ok', true, 'stage', v_stage, 'next', v_next, 'done', v_next is null);
end;
$function$;

create or replace function relay.dm_migrate_step(p_user uuid, p_next jsonb default null, p_days integer default 90, p_limit integer default 500) returns jsonb
 language sql security definer set search_path to ''
as $function$
  select relay.dm_step(p_user, array['merge', 'copy', 'marks', 'attachments'], p_days, p_limit, p_next);
$function$;

create or replace function relay.dm_rollback_step(p_user uuid, p_next jsonb default null, p_limit integer default 500) returns jsonb
 language sql security definer set search_path to ''
as $function$
  select case when relay.dm_rooms_on(p_user) then jsonb_build_object('error', 'still_on')
    else relay.dm_step(p_user, array['return', 'return_marks', 'attachments'], 90, p_limit, p_next) end;
$function$;

create or replace function relay.dm_migration_check(p_user uuid default null, p_days integer default 90)
 returns table (user_id uuid, old_rows bigint, old_letters bigint, moved_letters bigint, missing_letters bigint, notice_letters bigint, self_letters bigint, unknown_letters bigint,
                pair_rooms bigint, window_rooms bigint, room_letters bigint, unreturned_letters bigint, old_pending bigint, new_pending bigint, attachments_left bigint)
 language sql stable security definer set search_path to ''
as $function$
  select t.owner_user, o.old_rows, o.old_letters, o.moved, o.missing, o.notices, o.self, o.unknown,
         g.rooms, g.window_rooms, n.letters, n.unreturned, p.old_pending, q.new_pending, a.left_over
    from relay.tenants t
    cross join lateral (
      select coalesce(sum(x.cnt), 0)::bigint as old_rows, count(*) as old_letters, count(*) filter (where x.moved) as moved,
             count(*) filter (where not x.notice and not x.moved and x.ends[1] <> x.ends[2]) as missing,
             count(*) filter (where x.notice) as notices,
             count(*) filter (where not x.notice and not x.moved and x.ends[1] = x.ends[2]) as self,
             count(*) filter (where not x.notice and not x.moved and (x.ends[1] is null or x.ends[2] is null)) as unknown
        from (select y.cnt, y.notice, y.moved, case when not y.notice and not y.moved then relay.dm_letter_ends(y.id) end as ends
                from (select (array_agg(m.id order by m.id))[1] as id, count(*) as cnt, coalesce(bool_or(m.kind like 'notice:%'), false) as notice, bool_and(l.legacy_id is not null) as moved
                        from relay.messages m left join relay.dm_legacy_ids l on l.legacy_id = m.id
                       where m.tenant_id = t.id and m.created_at >= now() - make_interval(days => p_days)
                       group by coalesce(m.fanout_id, m.id)) y) x) o
    cross join lateral (
      select count(*) as rooms, count(*) filter (where r.pair_a like 'n:%' or r.pair_b like 'n:%') as window_rooms
        from relay.rooms r where r.tenant_id = t.id and r.kind = 'pair') g
    cross join lateral (
      select count(*) as letters, count(*) filter (where not exists (
               select 1 from relay.dm_legacy_ids l join relay.messages m on m.id = l.legacy_id where l.room_id = z.room_id and l.seq = z.seq)) as unreturned
        from relay.room_messages z join relay.rooms r on r.id = z.room_id and r.kind = 'pair' where r.tenant_id = t.id) n
    cross join lateral (
      select count(*) as old_pending from (
        select 1 from relay.messages m join relay.dm_legacy_ids l on l.legacy_id = m.id
          join relay.room_messages z on z.room_id = l.room_id and z.seq = l.seq
          join relay.room_cursors c on c.room_id = l.room_id and c.node = m.to_node and c.identity <> z.from_identity
         where m.tenant_id = t.id and z.from_kind is distinct from 'system'
         group by l.room_id, l.seq, c.identity, c.node having bool_and(m.acked_at is null)) x) p
    cross join lateral (
      select count(*) as new_pending from relay.room_cursors c join relay.rooms r on r.id = c.room_id and r.tenant_id = t.id
        join relay.room_messages z on z.room_id = c.room_id and z.seq > c.acked_seq and not (z.seq <@ c.acked_ahead)
         and z.from_identity <> c.identity and z.from_kind is distinct from 'system') q
    cross join lateral (
      select count(*) as left_over from relay.attachments f left join relay.rooms r on r.id = f.room_id and r.kind = 'pair'
       where f.tenant_id = t.id and case when relay.dm_rooms_on(t.owner_user) then exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = f.message_id) else r.id is not null end) a
   where p_user is null or t.owner_user = p_user
   order by t.owner_user;
$function$;

do $grants$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'relay' and p.proname in ('dm_seat', 'dm_seats', 'dm_letter_ends', 'dm_identity_now', 'dm_ever_on', 'dm_import_cursor', 'dm_sync_marks', 'dm_fill_replies',
       'dm_resequence', 'dm_copy_batch', 'dm_marks_batch', 'dm_adopt',
       'dm_merge_batch', 'dm_attachments_batch', 'dm_covered', 'dm_person_screens', 'dm_return_batch', 'dm_return_marks_batch', 'dm_step',
       'dm_migrate_step', 'dm_rollback_step', 'dm_migration_check')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end
$grants$;
grant execute on function relay.dm_migrate_step(uuid, jsonb, integer, integer) to service_role;
grant execute on function relay.dm_rollback_step(uuid, jsonb, integer) to service_role;
grant execute on function relay.dm_migration_check(uuid, integer) to service_role;

commit;
