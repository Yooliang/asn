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

drop function if exists public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer);
create or replace function public.asn_relay_room_post_reply(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_reply_to_seq bigint DEFAULT NULL::bigint, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer, p_client_id uuid DEFAULT NULL::uuid, p_reply jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
  v_reply bigint;
  v_reply_from text;
  v_mentions text[] := coalesce(p_mentions, array[]::text[]);
  v_res jsonb;
begin
  if p_client_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('asn_room_post_client:' || coalesce(p_room, '') || ':' || coalesce(p_node, '') || ':' || p_client_id::text, 0));
    v_res := public.asn_relay_room_post_lookup(p_node, p_room, p_client_id);
    if v_res is not null then
      return v_res;
    end if;
  end if;
  if v_key is not null and p_reply_to_seq is not null and relay.room_can(p_room, p_node, v_key) then
    select m.seq, m.from_member into v_reply, v_reply_from from relay.room_messages m
      where m.room_id = p_room and m.seq = p_reply_to_seq and m.from_kind is distinct from 'system';
  end if;
  if v_reply_from is not null and v_reply_from <> v_key and not (v_reply_from = any(v_mentions)) then
    v_mentions := array_prepend(v_reply_from, v_mentions);
  end if;
  v_res := public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user, p_ask_default, p_exec_default);
  if v_reply is not null and v_res ? 'seq' then
    update relay.room_messages set reply_to_seq = v_reply where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  if p_client_id is not null and v_res ? 'seq' then
    update relay.room_messages set client_node = p_node, client_id = p_client_id, client_reply = p_reply
      where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb) to service_role;

commit;
