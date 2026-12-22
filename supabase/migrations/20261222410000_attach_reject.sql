begin;

create or replace function public.asn_relay_attach_reject(p_node text, p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  update relay.attachments set status = 'expired', thumb = null
    where id = p_id and owner_node = p_node and status = 'pending';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_attach_reject(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_attach_reject(text, uuid) to service_role;

commit;
