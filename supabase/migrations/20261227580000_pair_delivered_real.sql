begin;

set local lock_timeout = '5s';

create or replace function relay.pair_done_seen(p_room text, p_identity text, p_done int8multirange) returns int8multirange
 language sql stable security definer set search_path to ''
as $function$
  select p_done * int8multirange(int8range(null, coalesce(max(m.seq), 0), '[]')) from relay.room_messages m
   where m.room_id = p_room and m.seq <@ p_done and m.from_identity is distinct from p_identity and m.from_kind is distinct from 'system'
$function$;
revoke all on function relay.pair_done_seen(text, text, int8multirange) from public, anon, authenticated;
grant execute on function relay.pair_done_seen(text, text, int8multirange) to service_role;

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
  perform relay.pair_cursor_put(p_room, p_identity, p_node, relay.pair_done_seen(p_room, p_identity, p_done), p_delivered);
  v_delivered_at := greatest(v_delivered_at, p_delivered_at, p_acked_at);
  v_acked_at := greatest(v_acked_at, p_acked_at);
  update relay.room_cursors k set delivered_at = v_delivered_at, acked_at = v_acked_at
   where k.room_id = p_room and k.identity = p_identity and k.node = p_node
     and (k.delivered_at, k.acked_at) is distinct from (v_delivered_at, v_acked_at);
end;
$function$;
revoke all on function relay.dm_import_cursor(text, text, text, int8multirange, bigint, timestamptz, timestamptz) from public, anon, authenticated;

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
    select range_agg(int8range(u.b, u.b + 1)) filter (where u.a <= c.acked_seq or u.a <@ c.acked_ahead),
           max(u.b) filter (where u.a <= c.delivered_seq and m.from_identity is distinct from c.identity and m.from_kind is distinct from 'system')
      into v_done, v_delivered from unnest(v_old, v_new) u(a, b) join relay.room_messages m on m.room_id = p_room and m.seq = u.b;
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
revoke all on function relay.dm_resequence(text) from public, anon, authenticated;

create or replace function relay.pair_reident(p_from text, p_to text) returns integer
 language plpgsql security definer set search_path to ''
as $function$
declare
  r relay.rooms%rowtype;
  t relay.rooms%rowtype;
  c relay.room_cursors%rowtype;
  v_other text;
  v_id text;
  v_done int8multirange;
  x int8range;
  v_n integer := 0;
begin
  for r in select * from relay.rooms where kind = 'pair' and p_from <> p_to and (pair_a = p_from or pair_b = p_from) order by id for update loop
    v_n := v_n + 1;
    v_other := case when r.pair_a = p_from then r.pair_b else r.pair_a end;
    if v_other = p_to then
      update relay.rooms set archived_at = coalesce(archived_at, now()) where id = r.id;
      continue;
    end if;
    select * into t from relay.rooms where kind = 'pair'
      and pair_a = least(v_other collate "C", p_to collate "C") and pair_b = greatest(v_other collate "C", p_to collate "C") for update;
    if not found then
      update relay.rooms set pair_a = least(v_other collate "C", p_to collate "C"), pair_b = greatest(v_other collate "C", p_to collate "C") where id = r.id;
      update relay.room_members
         set identity = p_to, member = relay.pair_member_key(p_to), partner_id = case when p_to like 'p:%' then substr(p_to, 3) end
       where room_id = r.id and identity = p_from;
      update relay.room_messages set from_identity = p_to, from_member = relay.pair_member_key(p_to) where room_id = r.id and from_identity = p_from;
      update relay.room_cursors set identity = p_to where room_id = r.id and identity = p_from;
      continue;
    end if;
    for c in select * from relay.room_cursors where room_id = r.id order by identity, node loop
      perform relay.pair_cursor(t.id, case when c.identity = p_from then p_to else c.identity end, c.node);
    end loop;
    update relay.room_messages
       set room_id = t.id, seq = seq + t.last_seq, reply_to_seq = reply_to_seq + t.last_seq,
           from_identity = case when from_identity = p_from then p_to else from_identity end,
           from_member = case when from_identity = p_from then relay.pair_member_key(p_to) else from_member end
     where room_id = r.id;
    update relay.attachments set room_id = t.id, room_seq = room_seq + t.last_seq where room_id = r.id;
    update relay.rooms set last_seq = t.last_seq + r.last_seq where id = t.id;
    update relay.room_members k set read_seq = t.last_seq + o.read_seq, read_at = greatest(k.read_at, o.read_at)
      from relay.room_members o
     where k.room_id = t.id and o.room_id = r.id and k.identity = case when o.identity = p_from then p_to else o.identity end
       and k.read_seq >= t.last_seq and o.read_seq > 0;
    for c in select * from relay.room_cursors where room_id = r.id order by identity, node loop
      v_id := case when c.identity = p_from then p_to else c.identity end;
      v_done := '{}';
      for x in select u from unnest(c.acked_ahead + int8multirange(int8range(1, c.acked_seq + 1))) u loop
        v_done := v_done + int8multirange(int8range(lower(x) + t.last_seq, upper(x) + t.last_seq));
      end loop;
      perform relay.pair_cursor_put(t.id, v_id, c.node, relay.pair_done_seen(t.id, v_id, v_done),
        (select t.last_seq + c.delivered_seq from relay.room_cursors k where k.room_id = t.id and k.identity = v_id and k.node = c.node and k.delivered_seq >= t.last_seq));
    end loop;
    delete from relay.room_cursors where room_id = r.id;
    delete from relay.room_members where room_id = r.id;
    delete from relay.rooms where id = r.id;
  end loop;
  return v_n;
end;
$function$;
revoke all on function relay.pair_reident(text, text) from public, anon, authenticated;
grant execute on function relay.pair_reident(text, text) to service_role;

commit;
