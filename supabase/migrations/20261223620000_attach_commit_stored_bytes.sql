begin;

drop function if exists public.asn_relay_attach_commit(text, uuid, integer, text);

create or replace function public.asn_relay_attach_commit(p_node text, p_id uuid, p_bytes integer, p_mime text, p_stored_bytes integer default null)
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
  if p_stored_bytes is not null and (p_stored_bytes < 1 or p_stored_bytes > a.bytes or a.kind <> 'image') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.attachments set status = 'ready', committed_at = now(),
    bytes = coalesce(p_stored_bytes, a.bytes),
    sha256 = case when p_stored_bytes is null or p_stored_bytes = a.bytes then a.sha256 end
    where id = p_id;
  return jsonb_build_object('ok', true, 'path', a.storage_path);
end;
$function$;

revoke all on function public.asn_relay_attach_commit(text, uuid, integer, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_attach_commit(text, uuid, integer, text, integer) to service_role;

commit;
