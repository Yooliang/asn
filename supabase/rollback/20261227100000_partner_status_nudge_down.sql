begin;

drop function if exists public.asn_relay_status_nudge(text, text);
alter table relay.partners drop column if exists last_status_nudge_at;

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
  end if;
  return jsonb_build_object('node', v_node, 'partner', v_partner);
end;
$function$;
alter table relay.partners drop column if exists last_sent_at;

commit;
