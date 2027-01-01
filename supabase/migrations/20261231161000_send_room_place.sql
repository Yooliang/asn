begin;

set local lock_timeout = '5s';

create or replace function relay.dm_sent_reply(p_node text, p_client_id uuid) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select s.sent - case when relay.dm_rooms_on_node(p_node) then '{}'::text[] else '{room,seq}'::text[] end
    from (select relay.dm_sent(p_node, p_client_id) as sent) s
$function$;

revoke all on function relay.dm_sent_reply(text, uuid) from public, anon, authenticated;
grant execute on function relay.dm_sent_reply(text, uuid) to service_role;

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
  return jsonb_build_object('id', v_out -> 'id', 'room', v_out -> 'room', 'seq', v_out -> 'seq', 'bell_topic', v_out -> 'bell_topics' -> 0, 'sync_topics', v_out -> 'sync_topics')
    || case when v_peer like 'u:%' then jsonb_build_object('bell_topics', v_out -> 'bell_topics', 'fanout', jsonb_array_length(v_out -> 'bell_topics')) else '{}'::jsonb end;
end;
$function$;

create or replace function relay.dm_peek(p_node text, p_label text, p_partner_id text) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  with w as materialized (select * from relay.dm_waiting(p_node, p_label, p_partner_id, null))
  select jsonb_build_object('count', (select count(*) from w), 'messages', (
    select coalesce(jsonb_agg(jsonb_build_object('id', j -> 'id', 'from_node', j -> 'from_node', 'from_agent', j -> 'from_agent',
        'to_partner_id', j -> 'to_partner_id', 'from_partner_id', j -> 'from_partner_id', 'created_at', j -> 'created_at',
        'body', left(j ->> 'body', 200), 'kind', j -> 'kind', 'from_owner', j -> 'from_owner')
        || case when j ? 'room' then jsonb_build_object('room', j -> 'room', 'seq', j -> 'seq') else '{}'::jsonb end order by o), '[]'::jsonb)
      from jsonb_array_elements(relay.dm_letters((select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from (select * from w order by w.at, w.id limit 50) s), p_node)) with ordinality e(j, o)))
$function$;

create or replace function public.asn_relay_send_idem(
  p_client_id uuid,
  p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid,
  p_expects_reply boolean default null::boolean, p_signed_user uuid default null::uuid,
  p_as_person boolean default false, p_voice boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r jsonb;
begin
  if p_client_id is null then
    if p_voice is true then
      return public.asn_relay_send_voice(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                         p_expects_reply, p_signed_user, p_as_person, true);
    end if;
    return public.asn_relay_send(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                 p_expects_reply, p_signed_user, p_as_person);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('asn_send_idem:' || coalesce(p_from_node, '') || ':' || p_client_id::text, 0));

  v_r := relay.dm_sent_reply(p_from_node, p_client_id);
  if v_r is not null then
    return v_r || jsonb_build_object('duplicate', true);
  end if;

  if p_voice is true then
    v_r := public.asn_relay_send_voice(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                       p_expects_reply, p_signed_user, p_as_person, true);
  else
    v_r := public.asn_relay_send(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                 p_expects_reply, p_signed_user, p_as_person);
  end if;
  if v_r ? 'id' and not (v_r ? 'error') then
    update relay.messages set client_id = p_client_id
      where id = (v_r ->> 'id')::uuid and from_node = p_from_node;
    if not found then
      perform relay.pair_sent_mark(p_from_node, (v_r ->> 'id')::uuid, p_client_id, false);
    end if;
  end if;
  return v_r;
end;
$function$;

create or replace function public.asn_relay_send_lookup(p_node text, p_client_id uuid)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select relay.dm_sent_reply(p_node, p_client_id);
$function$;

commit;
