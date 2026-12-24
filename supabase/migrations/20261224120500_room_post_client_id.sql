begin;

alter table relay.room_messages add column if not exists client_node text;
alter table relay.room_messages add column if not exists client_id uuid;
alter table relay.room_messages add column if not exists client_reply jsonb;

create unique index if not exists room_messages_client_uidx
  on relay.room_messages (room_id, client_node, client_id) where client_id is not null;

create or replace function public.asn_relay_room_post_lookup(p_node text, p_room text, p_client_id uuid)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object('seq', m.seq, 'reply', m.client_reply, 'duplicate', true)
    from relay.room_messages m
   where p_client_id is not null and m.room_id = p_room and m.client_node = p_node and m.client_id = p_client_id;
$function$;
revoke all on function public.asn_relay_room_post_lookup(text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_lookup(text, text, uuid) to service_role;

create or replace function public.asn_relay_room_post_idem(
  p_client_id uuid, p_reply jsonb,
  p_node text, p_agent text, p_room text, p_body text, p_mentions text[],
  p_owner boolean default false, p_signed_user uuid default null::uuid, p_reply_to_seq bigint default null::bigint,
  p_ask_default integer default null::integer, p_exec_default integer default null::integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_res jsonb;
begin
  if p_client_id is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('asn_room_post_idem:' || coalesce(p_room, '') || ':' || coalesce(p_node, '') || ':' || p_client_id::text, 0));
  v_res := public.asn_relay_room_post_lookup(p_node, p_room, p_client_id);
  if v_res is not null then
    return v_res;
  end if;
  if p_reply_to_seq is null then
    v_res := public.asn_relay_room_post(p_node, p_agent, p_room, p_body, p_mentions, p_owner, p_signed_user, p_ask_default, p_exec_default);
  else
    v_res := public.asn_relay_room_post_reply(p_node, p_agent, p_room, p_body, p_mentions, p_owner, p_signed_user, p_reply_to_seq, p_ask_default, p_exec_default);
  end if;
  if v_res ? 'seq' then
    update relay.room_messages set client_node = p_node, client_id = p_client_id, client_reply = p_reply
      where room_id = p_room and seq = (v_res ->> 'seq')::bigint;
  end if;
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_idem(uuid, jsonb, text, text, text, text, text[], boolean, uuid, bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_idem(uuid, jsonb, text, text, text, text, text[], boolean, uuid, bigint, integer, integer) to service_role;

commit;
