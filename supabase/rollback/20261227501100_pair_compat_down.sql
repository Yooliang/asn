begin;

set local lock_timeout = '5s';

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

drop function if exists relay.pair_note(text, text, uuid, text, text);
drop function if exists relay.pair_history(uuid, text, text, text, timestamptz, integer);
drop function if exists relay.dm_ack(text, text, text, uuid[]);
drop function if exists relay.dm_peek(text, text, text);
drop function if exists relay.dm_inbox(text, text, text, text[], timestamptz, uuid, integer);
drop function if exists relay.dm_letters(jsonb, text);
drop function if exists relay.stored_letter(relay.messages);
drop function if exists relay.pair_letter(relay.room_messages, text, text, text);
drop function if exists relay.node_is_owners(text);
drop function if exists relay.pair_kind(relay.room_messages);
drop function if exists relay.pair_reply_ref(relay.room_messages);
drop function if exists relay.pair_seat(text, text);
drop function if exists relay.dm_waiting(text, text, text, text[]);
drop function if exists relay.pair_done(text, text, text, bigint, timestamptz);
drop function if exists relay.pair_desks(text, text, text);
drop function if exists relay.pair_desk_ids(text, text, text);
drop function if exists relay.partner_last_name(text);
drop function if exists relay.dm_screen(text, boolean);
drop function if exists relay.pair_peer(text, uuid);
drop function if exists relay.pair_sent_mark(text, uuid, uuid, boolean);
drop function if exists relay.pair_send(text, text, text, text, text, uuid, boolean, uuid, boolean);
drop function if exists relay.dm_replied(uuid);
drop function if exists relay.pair_put(text, text, text, text, boolean, text, bigint, uuid, boolean, uuid, boolean, text, boolean);
drop function if exists relay.dm_seat_known(text);
drop function if exists relay.dm_sent(text, uuid);
drop function if exists relay.dm_recent(text);
alter table relay.room_messages drop column if exists reply_to_legacy;

commit;
