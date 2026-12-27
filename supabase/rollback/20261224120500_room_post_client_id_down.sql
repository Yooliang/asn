begin;

drop function if exists public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb);
create or replace function public.asn_relay_room_post_reply(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_reply_to_seq bigint DEFAULT NULL::bigint, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer)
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
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer) to service_role;

drop function if exists public.asn_relay_room_post_lookup(text, text, uuid);
drop index if exists relay.room_messages_client_uidx;
alter table relay.room_messages drop column if exists client_reply;
alter table relay.room_messages drop column if exists client_id;
alter table relay.room_messages drop column if exists client_node;

commit;
