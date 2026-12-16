begin;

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
  v_now_pub text;
  v_now_signer uuid;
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
        || '通常是重灌或重新安裝。同一個帳號、已更新的 ASN 會自動接受新金鑰，不用按忘記；還沒更新的電腦會先拒絕連線，更新 ASN 後就會自動接受。不是你做的話，請檢查登入帳號的安全。',
      30, interval '1 hour');
    if v_res ->> 'notify' = 'sent' then
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  select sign_pub, signed_by into v_now_pub, v_now_signer from relay.device_keys where node = p_node;
  return jsonb_build_object('ok', true, 'bell_topics', v_topics,
    'signed', v_now_pub = p_sign_pub and public.asn_user_owns_node(v_now_signer, p_node));
end;
$function$;
revoke all on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) to service_role;

commit;
