begin;

create or replace function public.asn_relay_sent_quota(p_from_node text, p_msg_id uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_none constant jsonb := jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  v_partner text;
  v_directed boolean;
begin
  if p_from_node is null or p_msg_id is null then
    return null;
  end if;
  select m.to_partner_id, m.to_agent is not null and m.person_user is null and m.fanout_id is null into v_partner, v_directed from relay.messages m where m.id = p_msg_id and m.from_node = p_from_node;
  if not found or not v_directed then
    return null;
  end if;
  if v_partner is null then
    return v_none;
  end if;
  return public.asn_relay_partner_quota_for(p_from_node, v_partner);
end;
$function$;

revoke all on function public.asn_relay_sent_quota(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_sent_quota(text, uuid) to service_role;

commit;
