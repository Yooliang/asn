begin;

set local lock_timeout = '5s';

alter table relay.device_key_alerts drop constraint if exists device_key_alerts_kind_check;
alter table relay.device_key_alerts add constraint device_key_alerts_kind_check check (kind in ('first', 'changed', 'repaired'));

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
      || '新指紋 ' || left(p_fp, 16) || '，已拒絕連線。如果是你重裝了那台，請到「' || coalesce(nullif(v_me, ''), relay.device_label(p_node)) || '」的設定 → 設備，開「' || coalesce(nullif(v_peer, ''), relay.device_label(p_peer)) || '」的「詳情」按「重新認這台」，再連一次；不是的話請不要按，並檢查登入帳號的安全。';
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
