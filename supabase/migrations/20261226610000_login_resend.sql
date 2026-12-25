begin;

set local lock_timeout = '5s';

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
  v_again := v_code.status = 'consumed' and p_key_hash is not null
    and v_code.last_poll_at > now() - interval '1 minute';
  if v_code.status = 'expired' or (v_code.status = 'consumed' and not v_again) then
    return jsonb_build_object('status', 'expired');
  end if;
  v_slow := not v_again and v_code.last_poll_at is not null and v_code.last_poll_at > now() - make_interval(secs => v_code.interval_s / 2.0);
  update relay.device_codes set last_poll_at = now() where id = v_code.id;
  if v_slow then
    return jsonb_build_object('error', 'slow_down');
  end if;
  if v_code.status = 'pending' then
    return jsonb_build_object('status', 'pending');
  end if;
  if p_key_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.nodes set key_hash = p_key_hash, last_seen_at = now()
    where id = v_code.node_id and created_via in ('device-code', 'cloud-invite') and (key_hash like 'pending:%' or (v_again and created_via = 'device-code' and last_seen_at = v_code.last_poll_at)) and status = 'active';
  if not found then
    return jsonb_build_object('status', 'expired');
  end if;
  update relay.device_codes set status = 'consumed' where id = v_code.id;
  select nullif(btrim(t.owner_name), '') into v_owner
    from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = v_code.node_id;
  return jsonb_build_object('status', 'approved', 'id', v_code.node_id, 'bell_topic', v_code.bell_topic, 'owner_name', v_owner,
    'bind_vendor', v_code.bind_vendor, 'bind_account', v_code.bind_account);
end;
$function$;
revoke all on function public.asn_device_code_poll(text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_poll(text, text) to service_role;

commit;
