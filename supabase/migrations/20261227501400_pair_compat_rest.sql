begin;

set local lock_timeout = '5s';

alter table relay.messages add column reply_ref uuid;

create or replace function relay.stored_letter(m relay.messages) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
      'id', (m).id, 'from_node', relay.person_view_node((m).tenant_id, (m).from_node, (m).from_agent, (m).person_user), 'from_agent', (m).from_agent,
      'to_node', (m).to_node, 'to_agent', (m).to_agent, 'body', (m).body,
      'to_partner_id', (m).to_partner_id, 'from_partner_id', (m).from_partner_id, 'about_partner_id', (m).about_partner_id,
      'reply_to', coalesce((m).reply_to, (m).reply_ref), 'created_at', (m).created_at, 'expects_reply', (m).expects_reply,
      'fanout_id', (m).fanout_id, 'voice', (m).voice, 'kind', (m).kind, 'from_owner', relay.node_is_owners((m).from_node),
      'sender_display', case when (m).owner_signed or (m).person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = (m).tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud' else (select r.engine from relay.roster r where r.node = (m).from_node and r.name = (m).from_agent) end,
      'trust', case when (m).owner_signed then 'owner' else 'member' end)
    || coalesce((select jsonb_build_object('room', l.room_id, 'seq', l.seq) from relay.dm_legacy_ids l where l.legacy_id = (m).id), '{}'::jsonb)
    from relay.nodes f where f.id = (m).from_node
$function$;

create or replace function relay.pair_origin(p_node text, p_id uuid) returns relay.messages
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v relay.messages%rowtype;
begin
  if relay.dm_rooms_on_node(p_node) then
    select s.node, s.label into v.from_node, v.from_agent
      from relay.dm_legacy_ids l
      join relay.room_messages m on m.room_id = l.room_id and m.seq = l.seq and m.from_kind is distinct from 'system' and m.at > now() - interval '24 hours'
      join relay.rooms r on r.id = m.room_id and r.archived_at is null and r.tenant_id = relay.node_tenant(p_node)
      join relay.room_members k on k.room_id = m.room_id and k.identity <> m.from_identity
      cross join lateral relay.pair_seat(m.from_identity, m.from_node) s
     where l.legacy_id = p_id and relay.dm_identity_has_node(k.identity, p_node);
  end if;
  return v;
end;
$function$;

create or replace function relay.mail_waiting(p_node text) returns table (to_agent text, to_partner_id text, created_at timestamptz)
 language plpgsql stable security definer set search_path to ''
as $function$
begin
  if relay.dm_rooms_on_node(p_node) then
    return query select w.desk, case when w.identity like 'p:%' then substr(w.identity, 3) else (select m.to_partner_id from relay.messages m where w.stored and m.id = w.id) end, w.at
      from relay.dm_waiting(p_node, null, null, null) w;
  else
    return query select m.to_agent, m.to_partner_id, m.created_at from relay.messages m where m.to_node = p_node and m.acked_at is null;
  end if;
end;
$function$;

create or replace function relay.pair_last_ack(p_node text, p_desk text) returns timestamptz
 language plpgsql stable security definer set search_path to ''
as $function$
begin
  if not relay.dm_rooms_on_node(p_node) then
    return null;
  end if;
  return (select max(c.acked_at) from relay.pair_desks(p_node, null, null) d
            join relay.room_cursors c on c.room_id = d.room_id and c.identity = d.identity and c.node = p_node
           where d.desk is not distinct from p_desk and c.acked_at > now() - interval '7 days'
             and exists (select 1 from relay.room_messages m where m.room_id = d.room_id and m.from_identity is distinct from d.identity
                           and m.from_kind is distinct from 'system' and (m.seq <= c.acked_seq or m.seq <@ c.acked_ahead)));
end;
$function$;

create or replace function relay.pair_marks(p_user uuid, p_marks jsonb) returns jsonb
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_me text := 'u:' || p_user::text;
begin
  if not relay.dm_rooms_on(p_user) then
    return p_marks;
  end if;
  return p_marks || (
    select coalesce(jsonb_object_agg(x.key, greatest(x.ms, (p_marks ->> x.key)::bigint)), '{}'::jsonb)
      from (select case when k.identity like 'p:%' then substr(k.identity, 3) else k.identity end as key, floor(extract(epoch from m.at) * 1000)::bigint as ms
              from relay.rooms r
              join relay.room_members me on me.room_id = r.id and me.identity = v_me and me.read_seq > 0
              join relay.room_members k on k.room_id = r.id and k.identity <> v_me
              cross join lateral (select max(q.at) as at from relay.room_messages q where q.room_id = r.id and q.seq <= me.read_seq) m
             where r.kind = 'pair' and r.archived_at is null and (r.pair_a = v_me or r.pair_b = v_me) and m.at is not null) x);
end;
$function$;

create or replace function relay.pair_take_marks(p_user uuid, p_node text, p_marks jsonb) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := 'u:' || p_user::text;
  v_bells text[] := '{}';
  r record;
  v_seq bigint;
begin
  if not relay.dm_rooms_on(p_user) then
    return '{}'::jsonb;
  end if;
  for r in
    select g.id, g.last_seq, me.read_seq, max((e ->> 'at')::numeric) as ms
      from jsonb_array_elements(p_marks) e
      cross join lateral (select case when e ->> 'key' like 'p\_%' then 'p:' || (e ->> 'key') else e ->> 'key' end as id) o
      join relay.rooms g on g.kind = 'pair' and g.archived_at is null and g.pair_a = least(o.id collate "C", v_me collate "C") and g.pair_b = greatest(o.id collate "C", v_me collate "C")
      join relay.room_members me on me.room_id = g.id and me.identity = v_me
     where me.read_seq < g.last_seq
     group by g.id, g.last_seq, me.read_seq order by g.id
  loop
    select coalesce(min(m.seq) - 1, r.last_seq) into v_seq from relay.room_messages m
     where m.room_id = r.id and m.seq > r.read_seq and m.from_identity is distinct from v_me and m.from_kind is distinct from 'system'
       and floor(extract(epoch from m.at) * 1000) > r.ms;
    if relay.pair_mark_read(r.id, v_me, v_seq) then
      v_bells := v_bells || relay.pair_read_bells(r.id, v_me, p_node);
    end if;
  end loop;
  return case when v_bells = '{}' then '{}'::jsonb else jsonb_build_object('sync_topics', (select to_jsonb(array_agg(distinct b)) from unnest(v_bells) b)) end;
end;
$function$;

create or replace function relay.pair_seed(p_room text, p_member text, p_user uuid, p_node text, p_limit integer) returns integer
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_label text := substr(p_member, char_length(p_node) + 2);
  v_pid text := relay.partner_resolve(p_node, nullif(v_label, ''), true);
  v_t uuid := relay.user_tenant(p_user);
  v_alias text := public.asn_person_alias(p_user);
  v_copied integer := 0;
  v_seq bigint;
  r record;
begin
  for r in
    select * from (
      select * from (
        select (array_agg(m.body order by m.created_at, m.id))[1] as body,
               case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
               min(m.created_at) as at,
               case when bool_and(m.owner_signed) then 'owner' else 'member' end as trust
          from relay.messages m
         where m.tenant_id = v_t and m.person_user = p_user
           and not exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id)
           and case when m.from_agent is not distinct from v_alias
                 then case when v_pid is not null and m.to_partner_id is not null then m.to_partner_id = v_pid
                           else m.to_node = p_node and coalesce(m.to_agent, '') = v_label end
                 else case when v_pid is not null and m.from_partner_id is not null then m.from_partner_id = v_pid
                           else m.from_node = p_node and coalesce(m.from_agent, '') = v_label end end
         group by coalesce(m.fanout_id, m.id)
         order by min(m.created_at) desc limit p_limit
      ) o
      union all
      select h.body, h.dir, h.at, (select q.trust from relay.dm_legacy_ids l join relay.room_messages q on q.room_id = l.room_id and q.seq = l.seq where l.legacy_id = h.gid)
        from relay.pair_history(p_user, p_node, nullif(v_label, ''), v_pid, null, p_limit) h
      order by at desc limit p_limit
    ) g order by g.at
  loop
    v_seq := relay.room_append(p_room, case when r.dir = 'me' then '~u:' || p_user::text else p_member end,
                               coalesce(r.trust, case when r.dir = 'me' then 'owner' else 'member' end), left(r.body, 20000), '{}'::text[],
                               case when r.dir = 'me' then 'human' else 'ai' end, true,
                               case when r.dir = 'me' then p_user end, r.at);
    v_copied := v_copied + 1;
    if r.trust = 'owner' then
      update relay.room_messages q set owner_signed = true where q.room_id = p_room and q.seq = v_seq;
    end if;
  end loop;
  return v_copied;
end;
$function$;

do $grants$
declare
  f record;
begin
  for f in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'relay' and p.proname in ('stored_letter', 'pair_origin', 'mail_waiting', 'pair_last_ack', 'pair_marks', 'pair_take_marks', 'pair_seed') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end
$grants$;

commit;
