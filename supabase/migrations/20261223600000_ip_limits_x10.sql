begin;

-- 每 IP 限流提高至 10 倍（#6714，領隊指示）：註冊與重發兌換 10→100 次/小時、裝置授權登入 10→100 次/小時、額度查詢 600→6000 次/小時與查無代碼 30→300 次/小時。時間窗與其他條件不變；四支函式本體與現行版只差上述數字。LINE 登入的每 IP 上限在 _shared/liff_login.ts（60→600）。

CREATE OR REPLACE FUNCTION public.asn_relay_register(p_ip_hash text, p_code_hash text, p_id text, p_name text, p_kind text, p_machine text, p_note text, p_key_hash text, p_bell_topic text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv relay.invites%rowtype;
  v_n int;
  v_old uuid;
  v_has_old boolean;
begin
  delete from relay.register_attempts where at < now() - interval '1 day';
  select count(*) into v_n from relay.register_attempts
    where ip_hash = p_ip_hash and at > now() - interval '1 hour';
  if v_n >= 100 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.register_attempts (ip_hash) values (p_ip_hash);

  select * into v_inv from relay.invites where code_hash = p_code_hash for update;
  if not found or v_inv.used_at is not null or v_inv.expires_at < now() or v_inv.reissue_for is not null
     or (v_inv.for_id is not null and v_inv.for_id <> p_id) then
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  if p_id !~ '^[A-Za-z0-9_-]{1,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_inv.prefix is not null and left(p_id, char_length(v_inv.prefix)) <> v_inv.prefix then
    return jsonb_build_object('error', 'bad_id_prefix', 'prefix', v_inv.prefix);
  end if;
  if p_name is null or char_length(p_name) not between 1 and 100
     or p_machine is null or char_length(p_machine) not between 1 and 40 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 「t<數字>-」開頭的代號是留給其他租戶的（沒有前綴限制的邀請，也就是租戶 1 的，不能佔用）
  if p_id ~ '^t[0-9]+-' and v_inv.prefix is null then
    return jsonb_build_object('error', 'id_taken');
  end if;
  select tenant_id, true into v_old, v_has_old from relay.nodes where id = p_id;
  if coalesce(v_has_old, false) and (
       exists (select 1 from relay.nodes where id = p_id and status = 'active')
       or v_old is distinct from v_inv.tenant_id
     ) then
    return jsonb_build_object('error', 'id_taken');
  end if;
  if p_kind is null or p_kind not in ('claude', 'gpt', 'gemini', 'grok', 'other') then
    p_kind := 'other';
  end if;

  insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, note, status, last_seen_at, tenant_id)
    values (p_id, p_name, p_key_hash, p_bell_topic, p_kind, 'member', false, p_machine, left(p_note, 500), 'active', now(), v_inv.tenant_id)
    on conflict (id) do update set
      name = excluded.name, key_hash = excluded.key_hash, bell_topic = excluded.bell_topic,
      kind = excluded.kind, role = 'member', can_invite = false, machine = excluded.machine, note = excluded.note,
      status = 'active', last_seen_at = now();
  update relay.invites set used_at = now() where code_hash = p_code_hash;
  return jsonb_build_object('id', p_id, 'bell_topic', p_bell_topic);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_redeem_reissue(p_ip_hash text, p_code_hash text, p_id text, p_key_hash text, p_bell_topic text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv relay.invites%rowtype;
  v_n int;
begin
  delete from relay.register_attempts where at < now() - interval '1 day';
  select count(*) into v_n from relay.register_attempts
    where ip_hash = p_ip_hash and at > now() - interval '1 hour';
  if v_n >= 100 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.register_attempts (ip_hash) values (p_ip_hash);

  select * into v_inv from relay.invites where code_hash = p_code_hash for update;
  if not found or v_inv.used_at is not null or v_inv.expires_at < now()
     or v_inv.reissue_for is null or v_inv.reissue_for <> p_id then
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  update relay.nodes set key_hash = p_key_hash, bell_topic = p_bell_topic, last_seen_at = now()
    where id = p_id and status = 'active' and tenant_id is not distinct from v_inv.tenant_id;
  if not found then
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  update relay.invites set used_at = now() where code_hash = p_code_hash;
  return jsonb_build_object('id', p_id, 'bell_topic', p_bell_topic);
end;
$function$;

create or replace function public.asn_device_code_start(p_ip_hash text, p_device_hash text, p_user_hash text, p_interval integer default 5,
  p_kind text default null, p_label text default null, p_claim_vendor text default null, p_claim_account text default null,
  p_sign_pub text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_exp timestamptz;
  v_int integer := least(greatest(coalesce(p_interval, 5), 2), 30);
  v_label text := nullif(btrim(p_label), '');
  v_pub text := case when p_kind is null then p_sign_pub else null end;
begin
  if p_ip_hash is null or p_device_hash is null or p_user_hash is null
     or (p_kind is not null and p_kind <> 'cloud')
     or ((p_claim_vendor is null) <> (p_claim_account is null))
     or (p_claim_vendor is not null and (p_kind is distinct from 'cloud'
         or p_claim_vendor not in ('claude', 'codex', 'grok', 'muse') or char_length(p_claim_account) not between 3 and 120
         or p_claim_account <> lower(p_claim_account) or p_claim_account !~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$'))
     or (v_pub is not null and v_pub !~ '^[A-Za-z0-9_-]{43}$')
     or (v_label is not null and (char_length(v_label) > 40 or v_label ~ '[[:cntrl:]]')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.asn_device_code_sweep();
  if (select count(*) from relay.device_codes where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 100 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s, client_kind, client_name, claim_vendor, claim_account, for_pub, expires_at)
      values (p_device_hash, p_user_hash, p_ip_hash, v_int, p_kind, v_label, p_claim_vendor, p_claim_account, v_pub,
        now() + interval '10 minutes')
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp, 'interval', v_int);
end;
$function$;

create or replace function public.asn_relay_quota_read(p_ip_hash text, p_code_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_bucket timestamptz := date_trunc('hour', now());
  v_hits int;
  v_misses int;
  v_new boolean;
  v_u record;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  insert into relay.asn_quota_read_hits as h (ip_hash, bucket, hits) values (p_ip_hash, v_bucket, 1)
    on conflict (ip_hash, bucket) do update set hits = h.hits + 1
    returning h.hits, h.misses, (h.xmax = 0) into v_hits, v_misses, v_new;
  if v_new then
    delete from relay.asn_quota_read_hits where bucket < v_bucket - interval '1 hour';
  end if;
  if v_hits > 6000 or v_misses >= 300 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select vendor, plan, windows into v_u from relay.asn_user_accounts
    where share_hash = p_code_hash and seen_at > now() - interval '30 days';
  if not found then
    update relay.asn_quota_read_hits set misses = misses + 1 where ip_hash = p_ip_hash and bucket = v_bucket;
    return jsonb_build_object('record', null);
  end if;
  return jsonb_build_object('record', jsonb_build_object('vendor', v_u.vendor, 'plan', v_u.plan, 'windows', v_u.windows));
end;
$function$;

revoke all on function public.asn_relay_register(text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_register(text, text, text, text, text, text, text, text, text) to service_role;
revoke all on function public.asn_relay_redeem_reissue(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_redeem_reissue(text, text, text, text, text) to service_role;
revoke all on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) to service_role;
revoke all on function public.asn_relay_quota_read(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_quota_read(text, text) to service_role;

commit;
