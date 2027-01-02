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

commit;
