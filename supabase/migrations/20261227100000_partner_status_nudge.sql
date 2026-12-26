begin;

alter table relay.partners add column if not exists last_status_nudge_at timestamptz;
alter table relay.partners add column if not exists last_sent_at timestamptz;

create or replace function public.asn_relay_touch_active(p_node text, p_agent text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_node int := 0;
  v_partner int := 0;
begin
  if p_node is null or p_node = '' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.nodes n set last_active_at = now()
    where n.id = p_node and n.status = 'active'
      and (n.last_active_at is null or n.last_active_at <= now() - interval '10 seconds');
  get diagnostics v_node = row_count;
  if p_agent is not null and p_agent <> '' and char_length(p_agent) <= 100 then
    update relay.partners p set last_active_at = now()
      where p.node = p_node and p.current_name = p_agent
        and (p.last_active_at is null or p.last_active_at <= now() - interval '10 seconds');
    get diagnostics v_partner = row_count;
    update relay.partners p set last_sent_at = now()
      where p.node = p_node and p.current_name = p_agent
        and (p.last_sent_at is null or p.last_sent_at <= now() - interval '10 seconds');
  end if;
  return jsonb_build_object('node', v_node, 'partner', v_partner);
end;
$function$;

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
     and (p.last_sent_at is null or p.last_sent_at <= now() - interval '1 hour')
     and (p.last_status_nudge_at is null or p.last_status_nudge_at <= now() - interval '1 hour');
  return jsonb_build_object('nudge', found);
end;
$function$;

revoke all on function public.asn_relay_status_nudge(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_status_nudge(text, text) to service_role;

commit;
