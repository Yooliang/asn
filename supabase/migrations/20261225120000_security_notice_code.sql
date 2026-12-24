begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_term_view_notice(p_node text, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  r relay.term_views%rowtype;
  v_owner uuid;
  v_computer text;
  v_viewer text;
  v_window text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
begin
  select * into r from relay.term_views where id = p_id and to_node = p_node and status in ('accepted', 'watching', 'paused') for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if r.notified_at is not null then
    return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', '[]'::jsonb);
  end if;
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found or v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_viewer from relay.nodes where id = r.from_node;
  perform pg_advisory_xact_lock(hashtext('term_view_notice:' || p_node));
  v_window := left(regexp_replace(r.window_name, '[[:cntrl:]]', '', 'g'), 64);
  if r.scope = 'input' then
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_viewer, ''), relay.device_label(r.from_node)) || '」正在操作夥伴「' || v_window || '」的終端' || E'\n'
      || '可以在「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」打任何字，包括回答權限框。如果不是你，請馬上到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」打開那位夥伴的「終端」結束連線，或到設定頁關掉遠端。';
  else
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_viewer, ''), relay.device_label(r.from_node)) || '」正在看夥伴「' || v_window || '」的畫面' || E'\n'
      || '如果不是你，請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」打開那位夥伴的「終端」結束連線，或到設定頁關掉遠端。';
  end if;
  v_res := public.asn_relay_send_notice(p_node, 'view', v_body, 30, interval '1 hour',
    case when r.scope = 'input' then 'notice.view.control' else 'notice.view.watch' end,
    jsonb_build_object('device', coalesce(nullif(v_computer, ''), relay.device_label(p_node)), 'from', coalesce(nullif(v_viewer, ''), relay.device_label(r.from_node)), 'name', v_window));
  if v_res is null or v_res ? 'error' or v_res ->> 'notify' = 'failed' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  if v_res ->> 'notify' <> 'sent' then
    return jsonb_build_object('ok', true, 'notify', v_res ->> 'notify', 'bell_topics', '[]'::jsonb);
  end if;
  update relay.term_views set notified_at = now() where id = r.id;
  v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', v_topics);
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
  v_res := public.asn_relay_send_notice(p_node, 'device_key', v_body, 30, interval '1 hour',
    'notice.device_key.' || case when p_kind = 'changed' then 'changed' when coalesce(v_signed, false) then 'first_signed' else 'first_unsigned' end,
    jsonb_build_object('device', coalesce(nullif(v_me, ''), relay.device_label(p_node)), 'peer', coalesce(nullif(v_peer, ''), relay.device_label(p_peer)))
      || case when p_kind = 'first' and coalesce(v_signed, false) then '{}'::jsonb else jsonb_build_object('fingerprint', left(p_fp, 16)) end);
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
      30, interval '1 hour', 'notice.device_key.reissued', jsonb_build_object('device', coalesce(nullif(v_me, ''), relay.device_label(p_node))));
    if v_res ->> 'notify' = 'sent' then
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  select sign_pub, signed_by into v_now_pub, v_now_signer from relay.device_keys where node = p_node;
  return jsonb_build_object('ok', true, 'bell_topics', v_topics,
    'signed', v_now_pub = p_sign_pub and public.asn_user_owns_node(v_now_signer, p_node));
end;
$function$;

create or replace function public.asn_relay_node_mismatch_notice(p_node text, p_configured text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_here text;
  v_other text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_here
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_configured is null or p_configured !~ '^[A-Za-z0-9_-]{1,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    if p_configured <> p_node then
      select nullif(left(btrim(regexp_replace(coalesce(n.name, ''), '[[:cntrl:]]', '', 'g')), 40), '') into v_other
        from relay.nodes n where n.id = p_configured and n.owner_user = v_owner and n.status = 'active';
    end if;
    v_body := coalesce(nullif(v_here, ''), relay.device_label(p_node)) || '：雲端代理啟動時發現設定不對' || E'\n'
      || '它設定的是' || case when v_other is not null then '「' || v_other || '」' else '另一個節點' end
      || '，但金鑰對到的是「' || coalesce(nullif(v_here, ''), relay.device_label(p_node)) || '」。可能是貼上另一組設定時把金鑰蓋掉了。為了不用錯的身分收發信，它已經停下來；請把那邊的設定改回同一組再啟動。';
    perform pg_advisory_xact_lock(hashtext('node_mismatch_notice:' || p_node));
    if exists (select 1 from relay.messages where from_node = p_node and kind = 'notice:node_mismatch' and created_at > now() - interval '1 hour') then
      v_notify := 'rate_limited';
    elsif exists (select 1 from relay.messages where from_node = p_node and kind = 'notice:node_mismatch' and body = v_body and created_at > now() - interval '24 hours') then
      v_notify := 'duplicate';
    else
      v_res := public.asn_relay_send_notice(p_node, 'node_mismatch', v_body, 1, interval '1 hour',
        case when v_other is not null then 'notice.node_mismatch.other' else 'notice.node_mismatch.unknown' end,
        jsonb_build_object('device', coalesce(nullif(v_here, ''), relay.device_label(p_node))) || case when v_other is not null then jsonb_build_object('other', v_other) else '{}'::jsonb end);
      if v_res is null or v_res ? 'error' then
        v_notify := 'failed';
      else
        v_notify := coalesce(v_res ->> 'notify', 'failed');
        v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
      end if;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

create or replace function relay.new_device_check(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  n relay.nodes%rowtype;
  v_what text;
  v_body text;
  v_res jsonb;
  v_desktop boolean;
  v_has_old boolean;
begin
  perform pg_advisory_xact_lock(hashtext('new_device_check:' || coalesce(p_node, '')));
  select * into n from relay.nodes where id = p_node and status = 'active';
  if not found
     or n.platform is null
     or coalesce(n.kind, '') in ('web', 'cloud')
     or coalesce(n.created_via, '') = 'cloud-invite'
     or n.replace_asked_at is not null
     or n.new_device_noticed_at is not null
     or n.created_at <= now() - relay.device_replace_new_within()
     or n.owner_user is null
     or not public.asn_user_owns_node(n.owner_user, n.id) then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_desktop := n.platform in ('windows', 'macos', 'linux');
  v_has_old := exists (select 1 from relay.device_replace_old_nodes(p_node));
  if not v_desktop and not v_has_old then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_what := case when n.platform in ('android', 'ios') then '手機' else '電腦' end;
  v_body := '有一台新的' || v_what || '連上了：' || relay.device_label(n.id) || '。'
    || case when v_has_old then '它是用來取代舊設備的話，到設定 → 設備處理。' else '' end;
  v_res := public.asn_relay_send_notice(n.id, 'new_device', v_body, 1, relay.device_replace_new_within(),
    'notice.new_device.' || case when n.platform in ('android', 'ios') then 'phone' else 'computer' end || case when v_has_old then '_replace' else '' end,
    jsonb_build_object('name', relay.device_label(n.id)));
  if v_res is not null and v_res ->> 'notify' = 'sent' then
    update relay.nodes set new_device_noticed_at = now() where id = n.id;
  end if;
  return jsonb_build_object('ok', true, 'notify', coalesce(v_res ->> 'notify', 'failed'));
end;
$function$;

commit;
