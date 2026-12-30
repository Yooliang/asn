begin;

set local lock_timeout = '5s';

alter table relay.asn_update_requests add column if not exists again_for timestamptz;

create or replace function public.asn_relay_asn_update_poll(p_node text, p_version text, p_again boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r relay.asn_update_requests%rowtype;
  v_first boolean;
begin
  if p_again is not true then
    return public.asn_relay_asn_update_poll(p_node, p_version);
  end if;
  delete from relay.asn_update_requests where node = p_node and requested_at <= now() - interval '30 minutes';
  select * into v_r from relay.asn_update_requests where node = p_node for update;
  v_first := v_r.status = 'pending';
  if v_first then
    update relay.asn_update_requests set status = 'taken', from_version = p_version, updated_at = now(), again_for = requested_at where node = p_node returning * into v_r;
  elsif v_r.status = 'taken' and v_r.from_version is distinct from p_version then
    delete from relay.asn_update_requests where node = p_node;
    return jsonb_build_object('requested', false);
  end if;
  if v_r.status = 'taken' and v_r.again_for = v_r.requested_at then
    return jsonb_build_object('requested', true, 'request', jsonb_build_object('id', extract(epoch from v_r.requested_at)::text, 'again', not v_first,
      'taken_sec', greatest(0, floor(extract(epoch from now() - v_r.updated_at)))::int));
  end if;
  return jsonb_build_object('requested', false);
end;
$function$;
revoke all on function public.asn_relay_asn_update_poll(text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_update_poll(text, text, boolean) to service_role;

commit;
