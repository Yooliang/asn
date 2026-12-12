begin;

create or replace function public.asn_relay_acct_switch_cancel(p_actor text, p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_status text;
begin
  if p_actor is null or p_id is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform public.asn_relay_acct_expire();
  update relay.account_switches set status = 'failed', detail = '發起端取消了這次切換', done_at = now()
    where id = p_id and requested_by = p_actor and status = 'pending';
  if found then
    return jsonb_build_object('ok', true);
  end if;
  select s.status into v_status from relay.account_switches s where s.id = p_id and s.requested_by = p_actor;
  if v_status is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_status = 'taken' then
    return jsonb_build_object('error', 'taken');
  end if;
  return jsonb_build_object('error', 'done', 'status', v_status);
end;
$function$;

revoke all on function public.asn_relay_acct_switch_cancel(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_switch_cancel(text, uuid) to service_role;

commit;
