begin;

alter table relay.device_keys add column if not exists signed_by uuid;

create or replace function public.asn_device_key_trusted(p_asker text, p_node text, p_sign_pub text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select exists (
    select 1 from relay.device_keys k
    where k.node = p_node and k.sign_pub = p_sign_pub and k.signed_by is not null
      and public.asn_user_owns_node(k.signed_by, p_node)
      and public.asn_user_owns_node(k.signed_by, p_asker)
  );
$function$;
revoke all on function public.asn_device_key_trusted(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_key_trusted(text, text, text) to service_role;

create or replace function public.asn_relay_device_key_publish_signed(p_node text, p_sign_pub text, p_platform text, p_signed_user uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_me text;
  v_signer uuid;
  v_old_pub text;
  v_old_signer uuid;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
begin
  select tenant_id, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_t, v_me
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_sign_pub is null or p_sign_pub !~ '^[A-Za-z0-9_-]{43}$'
     or (p_platform is not null and p_platform not in ('desktop', 'android')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_signed_user is not null and public.asn_user_owns_node(p_signed_user, p_node) then
    v_signer := p_signed_user;
  end if;
  perform pg_advisory_xact_lock(hashtext('device_key_publish:' || p_node));
  select sign_pub, signed_by into v_old_pub, v_old_signer from relay.device_keys where node = p_node;
  if public.asn_user_owns_node(v_old_signer, p_node) and v_old_pub <> p_sign_pub and v_signer is null then
    return jsonb_build_object('error', 'sign_required');
  end if;
  insert into relay.device_keys (node, tenant_id, sign_pub, platform, signed_by) values (p_node, v_t, p_sign_pub, p_platform, v_signer)
    on conflict (node) do update set
      platform = case when relay.device_keys.platform = 'android' then 'android'
                      when relay.device_keys.sign_pub is distinct from excluded.sign_pub then excluded.platform
                      else coalesce(relay.device_keys.platform, excluded.platform) end,
      signed_by = case when relay.device_keys.sign_pub is distinct from excluded.sign_pub then excluded.signed_by
                       else coalesce(excluded.signed_by, relay.device_keys.signed_by) end,
      sign_pub = excluded.sign_pub,
      updated_at = now()
    where relay.device_keys.sign_pub is distinct from excluded.sign_pub
       or (relay.device_keys.platform is null and excluded.platform is not null)
       or (excluded.signed_by is not null and relay.device_keys.signed_by is distinct from excluded.signed_by);
  if v_signer is not null and v_old_pub is not null and v_old_pub <> p_sign_pub then
    v_res := public.asn_relay_send_notice(p_node, 'device_key',
      coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '：換了裝置金鑰' || E'\n'
        || '通常是重灌或重新安裝。記住舊金鑰的電腦會先拒絕連線，請到那台設定頁「認得的電腦」按忘記再連一次。不是你做的話，請檢查登入帳號的安全。',
      30, interval '1 hour');
    if v_res ->> 'notify' = 'sent' then
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) to service_role;

create or replace function public.asn_relay_device_key_publish(p_node text, p_sign_pub text, p_platform text)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_device_key_publish_signed(p_node, p_sign_pub, p_platform, null::uuid);
$function$;

create or replace function public.asn_device_key_get(p_user uuid, p_node text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_pub text;
  v_signer uuid;
begin
  if p_user is null or p_node is null or not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select sign_pub, signed_by into v_pub, v_signer from relay.device_keys where node = p_node;
  if v_pub is null then
    return jsonb_build_object('error', 'no_key');
  end if;
  return jsonb_build_object('sign_pub', v_pub, 'signed', coalesce(v_signer = p_user, false));
end;
$function$;

create or replace function public.asn_relay_device_key_alert(p_node text, p_peer text, p_kind text, p_fp text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_me text;
  v_peer text;
  v_body text;
  v_res jsonb;
  v_signed boolean;
  v_topics jsonb := '[]'::jsonb;
begin
  if p_peer is null or p_peer = p_node or p_kind is null or p_kind not in ('first', 'changed')
     or p_fp is null or p_fp !~ '^[0-9a-f]{16,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_me
    from relay.nodes where id = p_node and status = 'active';
  if not found or v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  if not public.asn_user_owns_node(v_owner, p_peer) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_peer from relay.nodes where id = p_peer;
  perform pg_advisory_xact_lock(hashtext('device_key_alert:' || p_node));
  delete from relay.device_key_alerts where sent_at < now() - interval '2 days';
  if exists (select 1 from relay.device_key_alerts where node = p_node and peer = p_peer and kind = p_kind and sent_at > now() - interval '1 day') then
    return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', '[]'::jsonb);
  end if;
  select public.asn_device_key_trusted(p_node, k.node, k.sign_pub) into v_signed from relay.device_keys k
    where k.node = p_peer and left(encode(sha256(convert_to('asn-device-fp-v1' || E'\n' || k.sign_pub, 'UTF8')), 'hex'), 16) = left(p_fp, 16);
  if p_kind = 'first' then
    v_body := coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」第一次連到「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」' || E'\n'
      || case when coalesce(v_signed, false)
           then '它登入的是同一個帳號，已自動記住。如果不是你，請檢查登入帳號的安全。'
           else '已記住它的設備金鑰（指紋 ' || left(p_fp, 16) || '）。如果不是你，請到「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」的設定頁「認得的電腦」按忘記，並檢查帳號。'
         end;
  else
    v_body := coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」的設備金鑰變了' || E'\n'
      || '新指紋 ' || left(p_fp, 16) || '，已拒絕連線。如果是你重裝了那台，請到「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」的設定頁「認得的電腦」按忘記再連一次；不是的話請不要按，並檢查帳號。';
  end if;
  v_res := public.asn_relay_send_notice(p_node, 'device_key', v_body, 30, interval '1 hour');
  if v_res is null or v_res ? 'error' or v_res ->> 'notify' = 'failed' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  if v_res ->> 'notify' <> 'sent' then
    return jsonb_build_object('ok', true, 'notify', v_res ->> 'notify', 'bell_topics', '[]'::jsonb);
  end if;
  insert into relay.device_key_alerts (node, peer, kind) values (p_node, p_peer, p_kind)
    on conflict (node, peer, kind) do update set sent_at = now();
  v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', v_topics);
end;
$function$;

commit;
