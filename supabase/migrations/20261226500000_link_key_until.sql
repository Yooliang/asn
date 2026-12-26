begin;

create or replace function public.asn_relay_link_key_until(p_node text, p_key_hash text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select case
      when n.key_hash = p_key_hash then jsonb_build_object('current', true)
      when n.prev_key_hash = p_key_hash and n.prev_key_until > now()
        then jsonb_build_object('until', floor(extract(epoch from n.prev_key_until))::bigint)
      else '{}'::jsonb
    end
    from relay.nodes n
   where n.id = p_node and n.status = 'active';
$function$;
revoke all on function public.asn_relay_link_key_until(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_link_key_until(text, text) to service_role;

commit;
