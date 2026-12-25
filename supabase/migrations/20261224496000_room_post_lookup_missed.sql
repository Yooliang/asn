begin;

create or replace function public.asn_relay_room_post_lookup(p_node text, p_room text, p_client_id uuid)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object('seq', m.seq, 'reply', m.client_reply, 'duplicate', true, 'from', m.from_member, 'suppressed', to_jsonb(m.suppressed))
    from relay.room_messages m
   where p_client_id is not null and m.room_id = p_room and m.client_node = p_node and m.client_id = p_client_id;
$function$;
revoke all on function public.asn_relay_room_post_lookup(text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_lookup(text, text, uuid) to service_role;

commit;
