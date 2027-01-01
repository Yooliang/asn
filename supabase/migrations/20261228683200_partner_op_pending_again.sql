begin;

set local lock_timeout = '5s';

alter table relay.partner_ops add column if not exists again boolean not null default false;

create or replace function public.asn_relay_partner_op_pending(p_node text, p_again boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_out jsonb;
begin
  if p_again is not true then
    return public.asn_relay_partner_op_pending(p_node);
  end if;
  update relay.partner_ops set status = 'failed', detail = 'expired', done_at = now()
    where node = p_node and status = 'pending' and created_at <= now() - interval '2 minutes';
  update relay.partner_ops set status = 'taken', taken_at = now(), again = true
    where node = p_node and status = 'pending';
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'partner_id', t.partner_id, 'op', t.op, 'session_id', t.session_id, 'new_name', t.new_name, 'model', t.model, 'note', t.note,
      'requested_by', t.requested_by,
      'requested_by_label', (select n.name from relay.nodes n where n.id = t.requested_by),
      'created_at', t.created_at, 'again', t.taken_at < now(), 'taken_sec', greatest(0, floor(extract(epoch from now() - t.taken_at)))::int,
      'age_sec', greatest(0, floor(extract(epoch from now() - t.created_at)))::int) order by t.created_at), '[]'::jsonb)
    into v_out from relay.partner_ops t
    where t.node = p_node and t.status = 'taken' and t.again;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_partner_op_pending(text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op_pending(text, boolean) to service_role;

commit;
