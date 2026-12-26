begin;

alter table relay.partners add column if not exists last_status_nudge_at timestamptz;

create or replace function public.asn_relay_status_nudge(p_node text, p_partner_id text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_node is null or p_node = '' or p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.partners p
     set last_status_nudge_at = now()
    from relay.nodes n
   where p.partner_id = p_partner_id and p.node = p_node and n.id = p.node and n.status = 'active'
     and relay.partner_name_on(p_node, p.partner_id) is not null
     and (p.status_at is null or p.status_at <= now() - interval '1 hour')
     and (p.last_active_at is null or p.last_active_at <= now() - interval '1 hour')
     and (p.last_status_nudge_at is null or p.last_status_nudge_at <= now() - interval '1 hour');
  return jsonb_build_object('nudge', found);
end;
$function$;

revoke all on function public.asn_relay_status_nudge(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_status_nudge(text, text) to service_role;

commit;
