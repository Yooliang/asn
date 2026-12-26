begin;

set local lock_timeout = '5s';

create or replace function relay.node_no_screen(p_node text)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select exists (select 1 from relay.asn_presence p where p.node = p_node and p.kind = 'headless')
     and not exists (select 1 from relay.asn_presence p where p.node = p_node and coalesce(p.kind, '') not in ('headless', 'cloud-agent-node', 'cloud-agent-python', 'muse'));
$function$;
revoke all on function relay.node_no_screen(text) from public, anon, authenticated;
grant execute on function relay.node_no_screen(text) to service_role;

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
  if p_peer is null or p_peer = p_node or p_kind is null or p_kind not in ('first', 'changed', 'repaired')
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
           else '已記住它的設備金鑰（指紋 ' || left(p_fp, 16) || '）。如果不是你，請檢查登入帳號的安全。'
         end;
  elsif p_kind = 'repaired' then
    v_body := coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」重新配對好了' || E'\n'
      || '已換成新的設備金鑰（指紋 ' || left(p_fp, 16) || '），不用再做什麼。如果不是你，請檢查登入帳號的安全。';
  else
    v_body := coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」的設備金鑰變了' || E'\n'
      || '新指紋 ' || left(p_fp, 16) || '，已拒絕連線。' || case when relay.node_no_screen(p_node)
           then '「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」沒有畫面，不能在那台重新認它。如果是你重裝了「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」，請把它的 ASN 更新到最新版、登入同一個帳號，再連一次就會自動認得；不是的話，請檢查登入帳號的安全。'
           else '如果是你重裝了那台，請到「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」的設定 → 設備，開「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」的「詳情」按「重新認這台」，再連一次；不是的話請不要按，並檢查登入帳號的安全。'
         end;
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

create or replace FUNCTION public.asn_relay_acct_report(p_node text, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_old jsonb;
  v_sub text;
  v_prev text;
  v_alerts text[] := '{}';
  v_email text;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_reason text;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  select accounts into v_old from relay.asn_accounts where node = p_node for update;
  v_old := coalesce(v_old, '[]'::jsonb);
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok'], true);
    if v_reason is not null then
      if jsonb_array_length(v_dropped) < 20 then
        v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
        v_reasons := v_reasons || jsonb_build_array(v_reason);
      end if;
      continue;
    end if;
    v_sub := null;
    v_prev := null;
    if v_row->>'vendor' = 'claude' then
      select e->>'sub_state' into v_prev from jsonb_array_elements(v_old) e
        where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email') limit 1;
      v_sub := case when v_row->>'sub_state' in ('active', 'lapsed') then v_row->>'sub_state' else (
        select e->>'sub_state' from jsonb_array_elements(v_old) e
          where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email')
            and e->>'sub_state' in ('active', 'lapsed') limit 1) end;
      if v_sub = 'lapsed' and v_prev is distinct from 'lapsed' and not (lower(v_row->>'email') = any(v_alerts)) then
        v_alerts := v_alerts || lower(v_row->>'email');
      end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'vendor', v_row->>'vendor', 'email', v_row->>'email', 'plan', coalesce(v_row->>'plan', ''), 'current', coalesce((v_row->>'current')::boolean, false))
      || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
      || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' and v_row ? 'usable_at' then jsonb_build_object('usable_at', v_row->>'usable_at') else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' and jsonb_typeof(v_row->'quota_fail') = 'string'
                and v_row->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')
           then jsonb_build_object('quota_fail', v_row->>'quota_fail')
             || case when jsonb_typeof(v_row->'quota_ok_at') = 'string'
                       and (v_row->>'quota_ok_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
                       and public.asn_relay_acct_iso(v_row->'quota_ok_at') = v_row->>'quota_ok_at'
                  then jsonb_build_object('quota_ok_at', v_row->>'quota_ok_at') else '{}'::jsonb end
           else '{}'::jsonb end
      || case when v_sub is not null then jsonb_build_object('sub_state', v_sub) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' then public.asn_relay_acct_quota(v_row) else '{}'::jsonb end);
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  if jsonb_array_length(v_out) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'mail_ids', '[]'::jsonb, 'bell_topics', '[]'::jsonb) || v_extra;
  end if;
  insert into relay.asn_accounts (node, accounts, updated_at) values (p_node, v_out, now())
    on conflict (node) do update set accounts = excluded.accounts, updated_at = excluded.updated_at;
  if coalesce(array_length(v_alerts, 1), 0) > 0 then
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_computer from relay.nodes where id = p_node;
    v_computer := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
    foreach v_email in array v_alerts loop
      v_body := v_computer || '：Claude 訂閱已失效' || E'\n'
        || '帳號 ' || v_email || ' 的訂閱已失效，這台的 Claude 夥伴會停擺。請到設定 → 帳號切換帳號，或去續訂。';
      begin
        v_res := public.asn_relay_send_notice(p_node, 'subscription', v_body, 3, interval '1 hour');
        if v_res is not null and not (v_res ? 'error') and v_res ->> 'notify' = 'sent' then
          if v_res -> 'send' ->> 'id' is not null then
            v_ids := v_ids || to_jsonb(v_res -> 'send' ->> 'id');
          end if;
          v_topics := v_topics || case when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics' else '[]'::jsonb end;
        end if;
      exception when others then
        raise warning 'asn_relay_acct_report: 訂閱失效通知寄送失敗（node=%）：%', p_node, sqlerrm;
      end;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_out), 'mail_ids', v_ids, 'bell_topics', v_topics) || v_extra;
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
        || '通常是重灌或重新安裝。同一個帳號、已更新的 ASN 會自動接受新金鑰，不用再做什麼；還沒更新的電腦會先拒絕連線，更新 ASN 後就會自動接受。不是你做的話，請檢查登入帳號的安全。',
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

revoke all on function public.asn_relay_device_key_alert(text, text, text, text) from public, anon, authenticated;
revoke all on function public.asn_relay_acct_report(text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_device_key_alert(text, text, text, text) to service_role;
grant execute on function public.asn_relay_acct_report(text, jsonb) to service_role;
grant execute on function public.asn_relay_device_key_publish_signed(text, text, text, uuid) to service_role;

commit;
