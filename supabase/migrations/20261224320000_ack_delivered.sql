begin;

create or replace function public.asn_relay_ack(p_node text, p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  update relay.messages set acked_at = now(), delivered_at = coalesce(delivered_at, now())
    where to_node = p_node and id = any(p_ids) and acked_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
revoke all on function public.asn_relay_ack(text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_ack(text, uuid[]) to service_role;

commit;
