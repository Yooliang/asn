begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_room_out_of_cards(p_room text, p_members text[])
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('refs', coalesce(jsonb_agg('x:' || m.member_ref::text order by m.member), '[]'::jsonb))
    from relay.room_members m
   where m.room_id = p_room and m.left_at is null and m.member = any(coalesce(p_members, '{}'))
     and coalesce(m.partner_id, relay.room_member_partner(m.member)) is not null;
$function$;

revoke all on function public.asn_relay_room_out_of_cards(text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_room_out_of_cards(text, text[]) to service_role;

commit;
