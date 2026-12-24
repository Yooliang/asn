begin;

set local lock_timeout = '5s';

alter table relay.rooms add constraint rooms_pair_id_check check (kind <> 'pair' or id ~ '^dm-[0-9a-f]{20}$');

create or replace function relay.dm_rooms_on_node(p_node text) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce((select relay.dm_rooms_on(t.owner_user) from relay.nodes n join relay.tenants t on t.id = n.tenant_id
                    where n.id = p_node and n.status = 'active' and t.owner_user is not null), false)
$function$;

create or replace function relay.dm_state(p_node text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select case when relay.dm_rooms_on_node(p_node) then jsonb_build_object('dm_rooms', true) else '{}'::jsonb end
$function$;

create or replace function relay.dm_actor(p_node text, p_label text, p_user uuid) returns text
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_label text := nullif(btrim(p_label), '');
  v_user uuid := relay.signed_user(p_node, p_user);
  v_id text;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return null;
  end if;
  if v_label is null and v_user is not null then
    return 'u:' || v_user::text;
  end if;
  if position('~' in v_label) > 0 or char_length(v_label) > 60 then
    return null;
  end if;
  v_id := relay.dm_identity(p_node, v_label, null);
  if v_id like 'u:%' and v_id is distinct from 'u:' || v_user::text then
    return null;
  end if;
  return v_id;
end;
$function$;

create or replace function relay.pair_actor(p_room text, p_node text, p_label text, p_user uuid) returns text
 language sql stable security definer set search_path to ''
as $function$
  select m.identity
    from relay.rooms r join relay.room_members m on m.room_id = r.id
   where r.id = p_room and r.kind = 'pair' and r.archived_at is null
     and r.tenant_id = relay.node_tenant(p_node) and relay.dm_rooms_on_node(p_node)
     and m.identity = relay.dm_actor(p_node, p_label, p_user) and m.left_at is null
$function$;

create or replace function relay.dm_identity_has_node(p_identity text, p_node text) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select exists (
    select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.id = p_node and n.status = 'active' and case left(p_identity, 2)
       when 'u:' then n.owner_user = t.owner_user and n.owner_user::text = substr(p_identity, 3)
       when 'p:' then exists (select 1 from relay.partners p where p.partner_id = substr(p_identity, 3) and p.node = n.id)
       when 'n:' then n.id = split_part(substr(p_identity, 3), '/', 1)
       else false end)
$function$;

create or replace function relay.dm_name(p_identity text) returns text
 language sql stable security definer set search_path to ''
as $function$
  select case left(p_identity, 2)
    when 'u:' then (select relay.person_name(t.owner_user) from relay.tenants t where t.owner_user::text = substr(p_identity, 3))
    when 'p:' then (select coalesce(p.current_name, n.name) from relay.partners p left join relay.nodes n on n.id = p.node where p.partner_id = substr(p_identity, 3))
    else case when position('/' in p_identity) > 0 then substr(p_identity, position('/' in p_identity) + 1)
              else (select n.name from relay.nodes n where n.id = substr(p_identity, 3)) end
  end
$function$;

create or replace function relay.dm_who(p_identity text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'key', p_identity, 'name', relay.dm_name(p_identity), 'kind', case when p_identity like 'u:%' then 'human' else 'ai' end,
    'partner_id', case when p_identity like 'p:%' then substr(p_identity, 3) end,
    'node', q.id, 'node_name', q.name))
    from (select 1) one left join relay.nodes q on q.id = case left(p_identity, 2)
      when 'p:' then (select p.node from relay.partners p where p.partner_id = substr(p_identity, 3))
      when 'n:' then split_part(substr(p_identity, 3), '/', 1) end
$function$;

create or replace function relay.pair_room(p_a text, p_b text, p_tenant uuid, p_by uuid) returns text
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_a text := least(p_a collate "C", p_b collate "C");
  v_b text := greatest(p_a collate "C", p_b collate "C");
  v_id text;
begin
  insert into relay.rooms (id, name, created_by, tenant_id, created_by_user, kind, pair_a, pair_b, member_cap)
    values ('dm-' || left(replace(gen_random_uuid()::text, '-', ''), 20), '兩人對話', '~u:' || p_by::text, p_tenant, p_by, 'pair', v_a, v_b, 2)
    on conflict (pair_a, pair_b) where kind = 'pair' do nothing
    returning id into v_id;
  if v_id is null then
    return (select r.id from relay.rooms r where r.kind = 'pair' and r.pair_a = v_a and r.pair_b = v_b and r.tenant_id = p_tenant and r.archived_at is null);
  end if;
  insert into relay.room_members (room_id, member, role, joined_via, identity, user_id, partner_id)
    select v_id, relay.pair_member_key(i.v), 'member', 'create', i.v,
           case when i.v like 'u:%' then substr(i.v, 3)::uuid end, case when i.v like 'p:%' then substr(i.v, 3) end
      from unnest(array[v_a, v_b]) i(v);
  return v_id;
end;
$function$;

create or replace function relay.pair_member_key(p_identity text) returns text
 language sql immutable set search_path to ''
as $function$
  select left('~' || p_identity, 120)
$function$;

create or replace function relay.pair_cursor_put(p_room text, p_identity text, p_node text, p_done int8multirange, p_delivered bigint) returns relay.room_cursors
 language plpgsql security definer set search_path to ''
as $function$
declare
  c relay.room_cursors%rowtype;
  v_last bigint;
  v_done int8multirange;
  v_stop bigint;
  v_acked bigint;
  v_ahead int8multirange;
  v_delivered bigint;
begin
  select * into c from relay.room_cursors where room_id = p_room and identity = p_identity and node = p_node for update;
  if not found then
    return null;
  end if;
  select r.last_seq into v_last from relay.rooms r where r.id = p_room;
  v_done := (c.acked_ahead + coalesce(p_done, '{}')) * int8multirange(int8range(0, v_last, '[]')) + int8multirange(int8range(0, c.acked_seq, '[]'));
  select m.seq into v_stop from relay.room_messages m
   where m.room_id = p_room and m.seq > c.acked_seq and m.seq <= v_last and not (m.seq <@ v_done)
     and m.from_identity is distinct from p_identity and m.from_kind is distinct from 'system'
     and m.seq > coalesce((select k.visible_from_seq from relay.room_members k where k.room_id = p_room and k.identity = p_identity), 0)
   order by m.seq limit 1;
  v_acked := greatest(c.acked_seq, coalesce(v_stop - 1, v_last));
  v_ahead := v_done * int8multirange(int8range(v_acked + 1, null));
  v_delivered := greatest(c.delivered_seq, case when p_delivered is not null then least(p_delivered, v_last) end, v_acked, upper(v_ahead) - 1);
  if (v_acked, v_ahead, v_delivered) is distinct from (c.acked_seq, c.acked_ahead, c.delivered_seq) then
    update relay.room_cursors
       set acked_seq = v_acked, acked_ahead = v_ahead, delivered_seq = v_delivered,
           acked_at = case when (v_acked, v_ahead) is distinct from (c.acked_seq, c.acked_ahead) then now() else acked_at end,
           delivered_at = case when v_delivered > c.delivered_seq then now() else delivered_at end
     where room_id = p_room and identity = p_identity and node = p_node
     returning * into c;
  end if;
  return c;
end;
$function$;

create or replace function relay.pair_cursor(p_room text, p_identity text, p_node text) returns relay.room_cursors
 language plpgsql security definer set search_path to ''
as $function$
declare
  c relay.room_cursors%rowtype;
  o relay.room_cursors%rowtype;
  v_done int8multirange := '{}';
  v_delivered bigint := 0;
  v_delivered_at timestamptz;
  v_acked_at timestamptz;
begin
  select * into c from relay.room_cursors where room_id = p_room and identity = p_identity and node = p_node;
  if found then
    return c;
  end if;
  if p_identity like 'u:%' then
    select coalesce(max(m.seq), 0) into v_delivered from relay.room_messages m join relay.nodes n on n.id = p_node
     where m.room_id = p_room and m.at <= n.created_at;
    v_done := int8multirange(int8range(0, v_delivered, '[]'));
  else
    for o in select * from relay.room_cursors where room_id = p_room and identity = p_identity order by node for update loop
      v_done := v_done + int8multirange(int8range(0, o.acked_seq, '[]')) + o.acked_ahead;
      v_delivered := greatest(v_delivered, o.delivered_seq);
      v_delivered_at := greatest(v_delivered_at, o.delivered_at);
      v_acked_at := greatest(v_acked_at, o.acked_at);
    end loop;
  end if;
  insert into relay.room_cursors (room_id, identity, node) values (p_room, p_identity, p_node) on conflict do nothing;
  perform relay.pair_cursor_put(p_room, p_identity, p_node, v_done, v_delivered);
  update relay.room_cursors set delivered_at = coalesce(v_delivered_at, delivered_at), acked_at = coalesce(v_acked_at, acked_at)
   where room_id = p_room and identity = p_identity and node = p_node returning * into c;
  if p_identity like 'p:%' then
    delete from relay.room_cursors where room_id = p_room and identity = p_identity and node <> p_node;
  end if;
  return c;
end;
$function$;

create or replace function relay.pair_cursor_view(c relay.room_cursors) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('delivered_seq', (c).delivered_seq, 'acked_seq', (c).acked_seq,
    'acked_ahead', coalesce((select jsonb_agg(jsonb_build_array(lower(x), upper(x) - 1) order by lower(x)) from unnest((c).acked_ahead) x), '[]'::jsonb))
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
    'replied_at', (select min(m.at) from relay.room_messages m
                    where m.room_id = p_room and m.seq > p_seq and m.reply_to_seq = p_seq and m.from_identity = o.identity and m.from_kind is distinct from 'system'))
    from relay.room_members o where o.room_id = p_room and o.identity <> p_from
$function$;

create or replace function relay.dm_nodes(p_identity text) returns text[]
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_ids text[];
begin
  if p_identity like 'u:%' then
    select array_agg(n.id) into v_ids from relay.nodes n where n.owner_user = substr(p_identity, 3)::uuid and n.status = 'active';
  elsif p_identity like 'p:%' then
    select array_agg(p.node) into v_ids from relay.partners p where p.partner_id = substr(p_identity, 3);
  else
    v_ids := array[split_part(substr(p_identity, 3), '/', 1)];
  end if;
  return coalesce((select array_agg(i.v order by i.v) from unnest(v_ids) i(v) where relay.dm_identity_has_node(p_identity, i.v)), array[]::text[]);
end;
$function$;

create or replace function relay.pair_wake_bells(p_identity text) returns text[]
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(distinct n.bell_topic), array[]::text[])
    from unnest(relay.dm_nodes(p_identity)) i(v) join relay.nodes n on n.id = i.v
   where p_identity not like 'u:%'
      or (coalesce(n.kind, '') <> 'cloud' and n.created_via is distinct from 'cloud-invite'
          and exists (select 1 from relay.asn_presence a where a.node = n.id and a.kind is null
                        and a.updated_at > now() - case when n.platform in ('android', 'ios') then interval '30 days' else relay.online_window() end))
$function$;

create or replace function relay.pair_sync_bells(p_identity text, p_except text) returns text[]
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(distinct n.bell_topic), array[]::text[])
    from unnest(relay.dm_nodes(p_identity)) i(v) join relay.nodes n on n.id = i.v
   where p_identity like 'u:%' and n.id is distinct from p_except and relay.node_cap_fresh(n.id, 'dm_sync')
$function$;

create or replace function relay.pair_mark_read(p_room text, p_identity text, p_seq bigint) returns boolean
 language plpgsql security definer set search_path to ''
as $function$
begin
  update relay.room_members set read_seq = p_seq, read_at = now()
   where room_id = p_room and identity = p_identity and read_seq < p_seq;
  return found;
end;
$function$;

create or replace function public.asn_relay_pair_open(p_node text, p_label text, p_signed_user uuid, p_peer_person boolean, p_peer_partner text, p_peer_node text, p_peer_label text) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := relay.dm_actor(p_node, p_label, p_signed_user);
  v_tenant uuid := relay.node_tenant(p_node);
  v_owner uuid;
  v_peer_label text := nullif(btrim(p_peer_label), '');
  v_peer text;
  v_room text;
begin
  if v_me is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not relay.dm_rooms_on_node(p_node) then
    return jsonb_build_object('error', 'dm_rooms_off');
  end if;
  select t.owner_user into v_owner from relay.tenants t where t.id = v_tenant;
  if coalesce(p_peer_person, false) or p_peer_node = public.asn_person_alias(v_owner) then
    v_peer := 'u:' || v_owner::text;
  elsif p_peer_partner is not null then
    if not exists (select 1 from relay.partners p join relay.nodes n on n.id = p.node
                    where p.partner_id = p_peer_partner and p.tenant_id = v_tenant and n.tenant_id = v_tenant) then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_peer := 'p:' || p_peer_partner;
  else
    if not exists (select 1 from relay.nodes n where n.id = p_peer_node and n.tenant_id = v_tenant and n.status = 'active') then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_peer := relay.dm_identity(p_peer_node, v_peer_label, null);
    if v_peer is null or (v_peer like 'n:%' and v_peer_label is not null
        and not exists (select 1 from relay.roster r where r.node = p_peer_node and r.name = v_peer_label)
        and not exists (select 1 from relay.asn_presence a where a.node = p_peer_node and a.window_name = v_peer_label)) then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  if v_peer = v_me then
    return jsonb_build_object('error', 'same_identity');
  end if;
  v_room := relay.pair_room(v_me, v_peer, v_tenant, v_owner);
  if v_room is null or relay.pair_actor(v_room, p_node, p_label, p_signed_user) is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('room', v_room, 'key', v_me, 'peer', relay.dm_who(v_peer));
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
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_node);
  v_reply bigint;
  v_seq bigint;
  v_legacy uuid := gen_random_uuid();
  v_old record;
  v_recent integer;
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
    select m.room_id, m.seq, m.legacy_id into v_old from relay.room_messages m where m.from_node = p_node and m.client_id = p_client_id;
    if not found then
      select l.room_id, l.seq, m.id as legacy_id into v_old
        from relay.messages m left join relay.dm_legacy_ids l on l.legacy_id = m.id
       where m.from_node = p_node and m.client_id = p_client_id;
    end if;
    if found then
      return jsonb_strip_nulls(jsonb_build_object('room', v_old.room_id, 'seq', v_old.seq, 'id', v_old.legacy_id)) || jsonb_build_object('duplicate', true);
    end if;
  end if;
  select m.identity into v_peer from relay.room_members m where m.room_id = p_room and m.identity <> v_me;
  if exists (select 1 from relay.partners p join relay.roster r on r.node = p.node and r.name = p.current_name
              where v_peer = 'p:' || p.partner_id and p.partner_id = substr(v_peer, 3) and r.receivable = false)
     or exists (select 1 from relay.roster r where v_peer like 'n:%' and r.node = split_part(substr(v_peer, 3), '/', 1)
                  and r.name = substr(v_peer, position('/' in v_peer) + 1) and r.receivable = false) then
    return jsonb_build_object('error', 'not_receivable');
  end if;
  select (select count(distinct coalesce(m.fanout_id, m.id)) from relay.messages m where m.from_node = p_node and m.created_at > now() - interval '1 minute')
       + (select count(*) from relay.room_messages m where m.from_node = p_node and m.at > now() - interval '1 minute')
    into v_recent;
  if v_recent >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select m.seq into v_reply from relay.room_messages m
   where m.room_id = p_room and m.seq = p_reply_to_seq and m.from_kind is distinct from 'system';
  v_seq := relay.room_append(p_room, relay.pair_member_key(v_me), case when v_signed then 'owner' else 'member' end, p_body, '{}'::text[],
                             case when v_me like 'u:%' then 'human' else 'ai' end, false,
                             (select t.owner_user from relay.tenants t where t.id = relay.node_tenant(p_node)));
  update relay.room_messages
     set from_identity = v_me, from_node = p_node, owner_signed = v_signed, expects_reply = p_expects_reply, client_id = p_client_id,
         voice = coalesce(p_voice, false), reply_to_seq = v_reply, legacy_id = v_legacy,
         push_due = case when v_peer like 'u:%' then now() end
   where room_id = p_room and seq = v_seq;
  insert into relay.dm_legacy_ids (legacy_id, room_id, seq) values (v_legacy, p_room, v_seq);
  if not exists (select 1 from relay.room_messages m join relay.room_members me on me.room_id = m.room_id and me.identity = v_me
                  where m.room_id = p_room and m.seq > greatest(me.read_seq, me.visible_from_seq) and m.seq < v_seq and m.from_identity is distinct from v_me and m.from_kind is distinct from 'system') then
    perform relay.pair_mark_read(p_room, v_me, v_seq);
  end if;
  if v_me not like 'u:%' then
    delete from relay.partner_archives a where a.key in (substr(v_me, 3), 'n:' || p_node || '/' || v_label);
  end if;
  return jsonb_build_object('room', p_room, 'seq', v_seq, 'id', v_legacy, 'from', v_me, 'push', v_peer like 'u:%',
                            'bell_topics', to_jsonb(relay.pair_wake_bells(v_peer)), 'sync_topics', to_jsonb(relay.pair_sync_bells(v_me, p_node)));
end;
$function$;

create or replace function public.asn_relay_pair_sent(p_node text, p_client_id uuid, p_room text, p_seq bigint, p_attachments uuid[]) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('room', m.room_id, 'seq', m.seq, 'id', m.legacy_id,
           'missing', (select coalesce(jsonb_agg(i.v), '[]'::jsonb) from unnest(coalesce(p_attachments, array[]::uuid[])) i(v)
                        where not exists (select 1 from relay.attachments a where a.id = i.v and a.owner_node = p_node and a.room_id = m.room_id and a.room_seq = m.seq)))
    from relay.room_messages m
   where m.from_node = p_node and ((p_client_id is not null and m.client_id = p_client_id) or (p_client_id is null and m.room_id = p_room and m.seq = p_seq))
   limit 1
$function$;

create or replace function public.asn_relay_pair_read(
  p_node text, p_label text, p_signed_user uuid, p_room text, p_since bigint, p_limit integer, p_tail boolean, p_mark boolean, p_pending boolean) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := relay.pair_actor(p_room, p_node, p_label, p_signed_user);
  v_pending boolean := coalesce(p_pending, false);
  v_tail boolean := coalesce(p_tail, false) and not coalesce(p_pending, false);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), case when coalesce(p_pending, false) then 50 else 200 end);
  c relay.room_cursors%rowtype;
  v_member relay.room_members%rowtype;
  v_since bigint;
  v_last bigint;
  v_msgs jsonb;
  v_max bigint;
  v_reads jsonb;
  v_moved boolean := false;
begin
  if v_me is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  c := relay.pair_cursor(p_room, v_me, p_node);
  select * into v_member from relay.room_members m where m.room_id = p_room and m.identity = v_me;
  select r.last_seq into v_last from relay.rooms r where r.id = p_room;
  v_since := case when v_pending then c.acked_seq else coalesce(p_since, case when v_tail then null else v_member.read_seq end) end;
  select coalesce(jsonb_agg(jsonb_build_object(
      'seq', s.seq, 'legacy_id', s.legacy_id, 'from', s.from_identity, 'from_node', s.from_node, 'from_name', relay.dm_name(s.from_identity),
      'from_kind', s.from_kind,
      'relation', case s.from_kind when 'system' then 'system' when 'human' then 'mine' else 'mine_ai' end,
      'trust', s.trust, 'body', s.body, 'mentions', '[]'::jsonb, 'at', s.at, 'is_seed', s.is_seed,
      'for_me', s.todo, 'pending', s.todo and s.seq > c.acked_seq and not (s.seq <@ c.acked_ahead),
      'expects_reply', s.expects_reply, 'reply_to_seq', s.reply_to_seq,
      'reply_to', (select jsonb_build_object('seq', q.seq, 'from', q.from_identity, 'from_kind', q.from_kind, 'from_label', relay.dm_name(q.from_identity),
                     'excerpt', left(btrim(regexp_replace(q.body, '\s+', ' ', 'g')), 80))
                     from relay.room_messages q where q.room_id = p_room and q.seq = s.reply_to_seq),
      'voice', s.voice, 'forwarded_from', s.forwarded_from, 'about_partner_id', s.about_partner_id, 'sys_topic', s.sys_topic
    ) order by s.seq), '[]'::jsonb), max(s.seq)
    into v_msgs, v_max
    from (
      select m.*, m.from_identity is distinct from v_me and m.from_kind is distinct from 'system' as todo
        from relay.room_messages m
       where m.room_id = p_room and m.seq > v_member.visible_from_seq and (v_since is null or m.seq > v_since)
         and (not v_pending or (m.from_identity is distinct from v_me and m.from_kind is distinct from 'system' and not (m.seq <@ c.acked_ahead)))
       order by case when v_since is null then -m.seq else m.seq end
       limit v_limit
    ) s;
  if v_max is not null and coalesce(p_mark, p_since is null and not v_tail and not v_pending) then
    v_moved := relay.pair_mark_read(p_room, v_me, v_max);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('seq', m.seq) || relay.pair_status(p_room, m.seq, v_me) order by m.seq), '[]'::jsonb) into v_reads
    from relay.room_messages m
   where m.room_id = p_room and m.seq > v_last - 40 and m.from_identity = v_me and m.from_kind is distinct from 'system';
  return jsonb_build_object('kind', 'pair', 'room', p_room, 'messages', v_msgs, 'last_seq', v_last, 'key', v_me,
    'read_seq', (select m.read_seq from relay.room_members m where m.room_id = p_room and m.identity = v_me),
    'peer', (select relay.dm_who(m.identity) from relay.room_members m where m.room_id = p_room and m.identity <> v_me),
    'cursor', relay.pair_cursor_view(c), 'reads', v_reads,
    'sync_topics', case when v_moved then to_jsonb(relay.pair_read_bells(p_room, v_me, p_node)) else '[]'::jsonb end);
end;
$function$;

create or replace function relay.pair_read_bells(p_room text, p_identity text, p_node text) returns text[]
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(distinct b.t), array[]::text[])
    from relay.room_members m cross join lateral unnest(relay.pair_sync_bells(m.identity, p_node)) b(t)
   where m.room_id = p_room
$function$;

create or replace function public.asn_relay_room_delivered(p_node text, p_label text, p_signed_user uuid, p_room text, p_upto bigint) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := relay.pair_actor(p_room, p_node, p_label, p_signed_user);
begin
  if v_me is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  if p_upto is null or p_upto < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.pair_cursor(p_room, v_me, p_node);
  return jsonb_build_object('ok', true) || relay.pair_cursor_view(relay.pair_cursor_put(p_room, v_me, p_node, null, p_upto));
end;
$function$;

create or replace function public.asn_relay_room_ack(p_node text, p_label text, p_signed_user uuid, p_room text, p_seqs bigint[], p_upto bigint) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_me text := relay.pair_actor(p_room, p_node, p_label, p_signed_user);
  v_done int8multirange := '{}';
  v_seq bigint;
  a relay.room_cursors%rowtype;
  b relay.room_cursors%rowtype;
begin
  if v_me is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  if (p_seqs is null and p_upto is null) or coalesce(array_length(p_seqs, 1), 0) > 100 or p_upto < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  a := relay.pair_cursor(p_room, v_me, p_node);
  for v_seq in select m.seq from relay.room_messages m where m.room_id = p_room and m.seq = any(p_seqs) loop
    v_done := v_done + int8multirange(int8range(v_seq, v_seq, '[]'));
  end loop;
  if p_upto > 0 then
    v_done := v_done + int8multirange(int8range(1, p_upto, '[]'));
  end if;
  b := relay.pair_cursor_put(p_room, v_me, p_node, v_done, null);
  return jsonb_build_object('ok', true) || relay.pair_cursor_view(b)
    || jsonb_build_object('sync_topics', case when v_me not like 'u:%' and (a.acked_seq, a.acked_ahead) is distinct from (b.acked_seq, b.acked_ahead)
         then to_jsonb(relay.pair_read_bells(p_room, v_me, p_node)) else '[]'::jsonb end);
end;
$function$;

create or replace function public.asn_relay_pair_take_push(p_node text) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
declare
  v_users jsonb;
begin
  with due as (
    select m.room_id, m.seq, m.push_due from relay.room_messages m
     where m.from_node = p_node and m.push_due is not null
       for update skip locked
  ), done as (
    update relay.room_messages m set push_due = null from due where m.room_id = due.room_id and m.seq = due.seq
    returning m.room_id, m.from_identity, due.push_due as at
  )
  select coalesce(jsonb_agg(distinct substr(o.identity, 3)), '[]'::jsonb) into v_users
    from done join relay.room_members o on o.room_id = done.room_id and o.identity <> done.from_identity and o.identity like 'u:%' and o.left_at is null
   where done.at > now() - interval '2 minutes';
  return jsonb_build_object('users', v_users);
end;
$function$;

create or replace function relay.pair_list(p_node text, p_user uuid) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  with me as (
    select 'u:' || p_user::text as i where p_user is not null
    union all select 'p:' || p.partner_id from relay.partners p where p.node = p_node
  ), rooms as (
    select r.*, me.i as mine from relay.rooms r join me on r.pair_a = me.i where r.kind = 'pair'
    union all select r.*, me.i from relay.rooms r join me on r.pair_b = me.i where r.kind = 'pair'
    union all select r.*, r.pair_a from relay.rooms r where r.kind = 'pair'
      and (r.pair_a = 'n:' || p_node or (r.pair_a > 'n:' || p_node || '/' and r.pair_a < 'n:' || p_node || '0'))
    union all select r.*, r.pair_b from relay.rooms r where r.kind = 'pair'
      and (r.pair_b = 'n:' || p_node or (r.pair_b > 'n:' || p_node || '/' and r.pair_b < 'n:' || p_node || '0'))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'room', r.id, 'key', r.mine, 'peer', relay.dm_who(case when r.mine = r.pair_a then r.pair_b else r.pair_a end),
      'last_seq', r.last_seq, 'read_seq', m.read_seq, 'last_at', lm.at, 'last_from', lm.from_identity, 'last_from_kind', lm.from_kind, 'last_body', left(lm.body, 120),
      'unread', (select count(*) from relay.room_messages x where x.room_id = r.id and x.seq > greatest(m.read_seq, m.visible_from_seq)
                   and x.from_identity is distinct from r.mine and x.from_kind is distinct from 'system'),
      'pending', (select (select count(*) from relay.room_messages x where x.room_id = r.id and x.seq > greatest(c.acked_seq, m.visible_from_seq) and not (x.seq <@ c.acked_ahead)
                            and x.from_identity is distinct from r.mine and x.from_kind is distinct from 'system')
                    from relay.room_cursors c where c.room_id = r.id and c.identity = r.mine and c.node = p_node),
      'cursor', (select relay.pair_cursor_view(c) from relay.room_cursors c where c.room_id = r.id and c.identity = r.mine and c.node = p_node)
    ) order by coalesce(lm.at, r.created_at) desc, r.id), '[]'::jsonb)
    from rooms r join relay.room_members m on m.room_id = r.id and m.identity = r.mine and m.left_at is null
    left join lateral (select x.at, x.from_identity, x.from_kind, x.body from relay.room_messages x where x.room_id = r.id order by x.seq desc limit 1) lm on true
   where r.archived_at is null and r.tenant_id = relay.node_tenant(p_node)
$function$;

create or replace function relay.pair_list_part(p_node text, p_user uuid) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select case when relay.dm_rooms_on_node(p_node) then relay.dm_state(p_node) || jsonb_build_object('pairs', relay.pair_list(p_node, p_user)) else '{}'::jsonb end
$function$;

create or replace function relay.pair_sent_status(p_node text, p_ids uuid[]) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.legacy_id) || relay.pair_status(m.room_id, m.seq, m.from_identity)), '[]'::jsonb)
    from relay.dm_legacy_ids l join relay.room_messages m on m.room_id = l.room_id and m.seq = l.seq
   where l.legacy_id = any(coalesce(p_ids, array[]::uuid[])) and m.from_node = p_node and relay.dm_rooms_on_node(p_node)
$function$;

create or replace function relay.pair_attach_ok(p_node text, p_room text) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select relay.dm_rooms_on_node(p_node) and exists (
    select 1 from relay.rooms r join relay.room_members m on m.room_id = r.id
     where r.id = p_room and r.kind = 'pair' and r.archived_at is null and r.tenant_id = relay.node_tenant(p_node)
       and m.left_at is null and relay.dm_identity_has_node(m.identity, p_node))
$function$;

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
      perform relay.pair_cursor_put(t.id, v_id, c.node, v_done,
        (select t.last_seq + c.delivered_seq from relay.room_cursors k where k.room_id = t.id and k.identity = v_id and k.node = c.node and k.delivered_seq >= t.last_seq));
    end loop;
    delete from relay.room_cursors where room_id = r.id;
    delete from relay.room_members where room_id = r.id;
    delete from relay.rooms where id = r.id;
  end loop;
  return v_n;
end;
$function$;

create or replace function relay.room_cursors_node_gone() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  delete from relay.room_cursors where node = new.id and identity not like 'p:%';
  return null;
end;
$function$;
create trigger room_cursors_node_gone after update of status on relay.nodes
  for each row when (old.status = 'active' and new.status is distinct from 'active') execute function relay.room_cursors_node_gone();

create or replace function relay.room_cursors_partner_gone() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  delete from relay.room_cursors c using relay.rooms r
   where r.kind = 'pair' and (r.pair_a = 'p:' || old.partner_id or r.pair_b = 'p:' || old.partner_id)
     and c.room_id = r.id and c.identity = 'p:' || old.partner_id;
  return null;
end;
$function$;
create trigger room_cursors_partner_gone after delete on relay.partners
  for each row execute function relay.room_cursors_partner_gone();

do $grants$
declare
  f record;
begin
  for f in select p.oid::regprocedure::text as sig, p.prorettype = 'trigger'::regtype as is_trigger
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (
              ('relay', 'dm_rooms_on_node'), ('relay', 'dm_state'), ('relay', 'dm_actor'), ('relay', 'pair_actor'), ('relay', 'dm_identity_has_node'), ('relay', 'dm_nodes'),
              ('relay', 'dm_name'), ('relay', 'dm_who'), ('relay', 'pair_room'), ('relay', 'pair_member_key'), ('relay', 'pair_cursor_put'), ('relay', 'pair_cursor'),
              ('relay', 'pair_cursor_view'), ('relay', 'pair_status'), ('relay', 'pair_wake_bells'), ('relay', 'pair_sync_bells'), ('relay', 'pair_mark_read'),
              ('relay', 'pair_read_bells'), ('relay', 'pair_list'), ('relay', 'pair_list_part'), ('relay', 'pair_sent_status'), ('relay', 'pair_attach_ok'),
              ('relay', 'pair_reident'), ('relay', 'room_cursors_node_gone'), ('relay', 'room_cursors_partner_gone'),
              ('public', 'asn_relay_pair_open'), ('public', 'asn_relay_pair_post'), ('public', 'asn_relay_pair_sent'), ('public', 'asn_relay_pair_read'), ('public', 'asn_relay_room_delivered'),
              ('public', 'asn_relay_room_ack'), ('public', 'asn_relay_pair_take_push')) loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if not f.is_trigger then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end
$grants$;

commit;
