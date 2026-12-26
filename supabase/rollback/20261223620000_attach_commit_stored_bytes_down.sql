begin;

drop function if exists public.asn_relay_attach_commit(text, uuid, integer, text, integer);

create or replace function public.asn_relay_attach_commit(p_node text, p_id uuid, p_bytes integer, p_mime text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  a relay.attachments%rowtype;
begin
  select * into a from relay.attachments where id = p_id and owner_node = p_node;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_bytes is null then
    return jsonb_build_object('peek', true, 'path', a.storage_path, 'status', a.status);
  end if;
  if a.status = 'ready' then
    return jsonb_build_object('ok', true, 'path', a.storage_path);
  end if;
  if a.status <> 'pending' or a.expires_at <= now() then
    return jsonb_build_object('error', 'expired');
  end if;
  if p_bytes is distinct from a.bytes or p_mime is distinct from a.mime then
    update relay.attachments set status = 'expired', thumb = null where id = p_id;
    return jsonb_build_object('error', 'size_mismatch', 'path', a.storage_path);
  end if;
  update relay.attachments set status = 'ready', committed_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'path', a.storage_path);
end;
$function$;

revoke all on function public.asn_relay_attach_commit(text, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.asn_relay_attach_commit(text, uuid, integer, text) to service_role;

commit;
