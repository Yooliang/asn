begin;

create or replace function public.asn_device_code_poll(p_device_hash text, p_key_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_code relay.device_codes%rowtype;
  v_slow boolean;
  v_owner text;
  v_again boolean;
begin
  if p_device_hash is null then
    return jsonb_build_object('error', 'invalid_device_code');
  end if;
  select * into v_code from relay.device_codes where device_hash = p_device_hash for update;
  if not found then
    return jsonb_build_object('error', 'invalid_device_code');
  end if;
  if v_code.for_node is not null then
    return jsonb_build_object('status', 'expired');
  end if;
  if v_code.status in ('pending', 'approved') and v_code.expires_at <= now() then
    perform relay.asn_device_code_sweep();
    return jsonb_build_object('status', 'expired');
  end if;
  v_again := v_code.status = 'consumed' and v_code.consumed_at > now() - interval '1 minute' and v_code.expires_at > now()
    and exists (select 1 from relay.nodes n where n.id = v_code.node_id and n.created_via = 'device-code' and n.status = 'active'
      and n.last_seen_at <= v_code.consumed_at and n.key_hash not like 'pending:%' and n.key_hash not like 'revoked:%');
  if v_code.status = 'expired' or (v_code.status = 'consumed' and not v_again) then
    return jsonb_build_object('status', 'expired');
  end if;
  v_slow := v_code.last_poll_at is not null and v_code.last_poll_at > now() - make_interval(secs => v_code.interval_s / 2.0);
  update relay.device_codes set last_poll_at = now() where id = v_code.id;
  if v_slow then
    return jsonb_build_object('error', 'slow_down');
  end if;
  if v_code.status = 'pending' then
    return jsonb_build_object('status', 'pending');
  end if;
  if exists (select 1 from relay.nodes n join relay.tenants t on t.id = n.tenant_id
      where n.id = v_code.node_id and t.status <> 'active') then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if p_key_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_again then
    update relay.nodes set key_hash = p_key_hash
      where id = v_code.node_id and created_via = 'device-code' and status = 'active' and last_seen_at <= v_code.consumed_at;
    if not found then
      return jsonb_build_object('status', 'expired');
    end if;
  else
    update relay.nodes set key_hash = p_key_hash, last_seen_at = now()
      where id = v_code.node_id and created_via in ('device-code', 'cloud-invite') and key_hash like 'pending:%' and status = 'active';
    if not found then
      return jsonb_build_object('status', 'expired');
    end if;
    update relay.device_codes set status = 'consumed', consumed_at = now() where id = v_code.id;
  end if;
  select nullif(btrim(t.owner_name), '') into v_owner
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = v_code.node_id;
  return jsonb_build_object('status', 'approved', 'id', v_code.node_id, 'bell_topic', v_code.bell_topic, 'owner_name', v_owner,
    'bind_vendor', v_code.bind_vendor, 'bind_account', v_code.bind_account);
end;
$function$;
revoke all on function public.asn_device_code_poll(text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_poll(text, text) to service_role;

commit;
