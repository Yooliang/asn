begin;

alter table relay.device_codes add column if not exists for_node text;
alter table relay.device_codes add column if not exists for_pub text;
alter table relay.device_codes drop constraint if exists device_codes_for_check;
alter table relay.device_codes add constraint device_codes_for_check
  check ((for_pub is null or for_pub ~ '^[A-Za-z0-9_-]{43}$') and (for_node is null or for_pub is not null));

create or replace function relay.asn_device_key_bind_targets()
 returns text[]
 language sql
 immutable
 set search_path to ''
as $function$
  select array['device-code']::text[];
$function$;
revoke all on function relay.asn_device_key_bind_targets() from public, anon, authenticated;

create or replace function relay.asn_device_key_bind_target_ok(p_node text)
 returns boolean
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_pub_platform text;
  v_signer uuid;
begin
  select * into v_n from relay.nodes where id = p_node and status = 'active';
  if not found then
    return false;
  end if;
  if v_n.created_via is null or not (v_n.created_via = any (relay.asn_device_key_bind_targets()))
     or coalesce(v_n.kind, '') in ('web', 'cloud') or coalesce(v_n.platform, '') in ('android', 'ios', 'web') then
    return false;
  end if;
  select platform, signed_by into v_pub_platform, v_signer from relay.device_keys where node = p_node;
  if coalesce(v_pub_platform, '') in ('android', 'web') then
    return false;
  end if;
  if public.asn_user_owns_node(v_signer, p_node) and v_n.created_via <> 'device-code' then
    return false;
  end if;
  return true;
end;
$function$;
revoke all on function relay.asn_device_key_bind_target_ok(text) from public, anon, authenticated;

create or replace function relay.asn_device_code_sweep()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  with gone as (
    update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
           bell_topic = 'revoked-bell-' || gen_random_uuid()::text
      where created_via in ('device-code', 'cloud-invite') and key_hash like 'pending:%'
        and id in (select node_id from relay.device_codes where status = 'approved' and expires_at <= now())
      returning id
  )
  delete from relay.device_keys where node in (select id from gone);
  update relay.device_codes set status = 'expired' where status in ('pending', 'approved') and expires_at <= now();
  delete from relay.device_codes where expires_at < now() - interval '1 day';
  delete from relay.device_code_attempts where at < now() - interval '1 day';
end;
$function$;
revoke all on function relay.asn_device_code_sweep() from public, anon, authenticated;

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
        || '通常是重灌或重新安裝。記住舊金鑰的電腦會先拒絕連線，請到那台設定頁「認得的電腦」按忘記再連一次。不是你做的話，請檢查登入帳號的安全。',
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

drop function if exists public.asn_device_code_start(text, text, text, integer, text, text, text, text);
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
  if (select count(*) from relay.device_codes where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s, client_kind, client_name, claim_vendor, claim_account, for_pub, expires_at)
      values (p_device_hash, p_user_hash, p_ip_hash, v_int, p_kind, v_label, p_claim_vendor, p_claim_account, v_pub,
        now() + case when p_kind = 'cloud' then interval '10 minutes' else interval '15 minutes' end)
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp, 'interval', v_int);
end;
$function$;
revoke all on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) to service_role;

create or replace function public.asn_device_key_bind_start(p_node text, p_sign_pub text, p_user_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_exp timestamptz;
begin
  if p_node is null or p_user_hash is null or p_sign_pub is null or p_sign_pub !~ '^[A-Za-z0-9_-]{43}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('device_key_bind:' || p_node));
  perform relay.asn_device_code_sweep();
  if not relay.asn_device_key_bind_target_ok(p_node) then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  if (select count(*) from relay.device_codes where for_node = p_node and created_at > now() - interval '1 hour') >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  update relay.device_codes set status = 'expired' where for_node = p_node and status = 'pending';
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, for_node, for_pub, expires_at)
      values ('bind:' || gen_random_uuid()::text, p_user_hash, 'bind:' || p_node, p_node, p_sign_pub, now() + interval '10 minutes')
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp);
end;
$function$;
revoke all on function public.asn_device_key_bind_start(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_key_bind_start(text, text, text) to service_role;

create or replace function public.asn_device_code_peek(p_user uuid, p_user_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_code relay.device_codes%rowtype;
  v_name text;
begin
  if p_user is null or p_user_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) from relay.device_code_attempts where user_id = p_user and at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into v_code from relay.device_codes
    where user_hash = p_user_hash and status = 'pending' and expires_at > now();
  if not found then
    insert into relay.device_code_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_code');
  end if;
  if v_code.for_node is not null then
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_name from relay.nodes where id = v_code.for_node;
    if not public.asn_user_owns_node(p_user, v_code.for_node) or not relay.asn_device_key_bind_target_ok(v_code.for_node) then
      insert into relay.device_code_attempts (user_id) values (p_user);
      return jsonb_build_object('error', 'invalid_code');
    end if;
    return jsonb_build_object(
      'kind', 'bind',
      'name', coalesce(nullif(v_name, ''), relay.device_label(v_code.for_node)),
      'age_s', greatest(floor(extract(epoch from now() - v_code.created_at)), 0)::integer,
      'replaces_key', exists (select 1 from relay.device_keys k where k.node = v_code.for_node and k.sign_pub <> v_code.for_pub));
  end if;
  return jsonb_build_object(
    'kind', coalesce(v_code.client_kind, 'host'),
    'name', v_code.client_name,
    'age_s', greatest(floor(extract(epoch from now() - v_code.created_at)), 0)::integer,
    'claim_vendor', v_code.claim_vendor,
    'claim_account', v_code.claim_account,
    'account_state', case when v_code.claim_vendor is null then null
      when exists (select 1 from relay.asn_user_accounts u
        where u.user_id = p_user and u.vendor = v_code.claim_vendor and u.account = v_code.claim_account)
      then 'existing' else 'new' end);
end;
$function$;
revoke all on function public.asn_device_code_peek(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_peek(uuid, text) to service_role;

drop function if exists public.asn_device_code_approve(uuid, text, text, text, text, text, text);
create or replace function public.asn_device_code_approve(p_user uuid, p_user_hash text, p_node_id text, p_name text, p_bell_topic text,
  p_vendor text default null, p_account text default null, p_bind boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_code relay.device_codes%rowtype;
  v_name text := nullif(btrim(p_name), '');
  v_id text := nullif(btrim(p_node_id), '');
  v_tries int := 0;
  v_cloud boolean;
  v_kind text;
  v_machine text;
  v_via text;
  v_res jsonb;
  v_node_name text;
begin
  if p_user is null or p_user_hash is null or p_bell_topic is null
     or (v_name is not null and (char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]'))
     or (v_id is not null and v_id !~ '^[A-Za-z0-9_-]{1,32}$')
     or ((p_vendor is null) <> (p_account is null))
     or (p_vendor is not null and (p_vendor not in ('claude', 'codex', 'grok', 'muse') or char_length(p_account) not between 3 and 120
         or p_account <> lower(p_account) or p_account !~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) from relay.device_code_attempts where user_id = p_user and at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into v_code from relay.device_codes
    where user_hash = p_user_hash and status = 'pending' and expires_at > now() for update;
  if not found then
    insert into relay.device_code_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_code');
  end if;
  if v_code.for_node is not null then
    if not coalesce(p_bind, false) then
      return jsonb_build_object('error', 'invalid_code');
    end if;
    if not public.asn_user_owns_node(p_user, v_code.for_node) or not relay.asn_device_key_bind_target_ok(v_code.for_node) then
      insert into relay.device_code_attempts (user_id) values (p_user);
      return jsonb_build_object('error', 'invalid_code');
    end if;
    v_t := relay.asn_ensure_tenant(p_user, null);
    if v_t.status <> 'active' then
      return jsonb_build_object('error', 'tenant_inactive');
    end if;
    v_res := public.asn_relay_device_key_publish_signed(v_code.for_node, v_code.for_pub, 'desktop', p_user);
    if v_res is null or v_res ? 'error' or coalesce((v_res ->> 'signed')::boolean, false) is not true then
      return jsonb_build_object('error', 'invalid_code');
    end if;
    update relay.device_codes set status = 'consumed', approved_user = p_user, node_id = v_code.for_node where id = v_code.id;
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_node_name from relay.nodes where id = v_code.for_node;
    insert into relay.account_events (user_id, event, node) values (p_user, 'device_key_bound', v_code.for_node);
    return jsonb_build_object('id', v_code.for_node, 'name', coalesce(nullif(v_node_name, ''), relay.device_label(v_code.for_node)),
      'kind', 'bind', 'signed', true, 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb));
  end if;
  v_cloud := coalesce(v_code.client_kind = 'cloud', false);
  if p_vendor is not null and not v_cloud then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_vendor is not null and v_code.claim_vendor is not null
     and (p_vendor <> v_code.claim_vendor or p_account <> v_code.claim_account) then
    return jsonb_build_object('error', 'account_mismatch');
  end if;
  v_name := coalesce(v_name, v_code.client_name);
  if v_name is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= 20
     or (v_cloud and (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') >= 10) then
    return jsonb_build_object('error', 'too_many');
  end if;
  v_kind := case when v_cloud then 'cloud' else 'other' end;
  v_machine := case when v_cloud then '雲端代理' else v_name end;
  v_via := case when v_cloud then 'cloud-invite' else 'device-code' end;
  if v_id is not null then
    if (v_t.id_prefix is not null and left(v_id, char_length(v_t.id_prefix)) <> v_t.id_prefix)
       or (v_t.id_prefix is null and v_id ~ '^t[0-9]+-') then
      return jsonb_build_object('error', 'bad_id_prefix', 'prefix', v_t.id_prefix);
    end if;
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, v_kind, 'member', false, v_machine, 'active', null, v_t.id, p_user, v_via);
    exception when unique_violation then
      return jsonb_build_object('error', 'id_taken');
    end;
  else
    loop
      v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
      begin
        insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
          values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, v_kind, 'member', false, v_machine, 'active', null, v_t.id, p_user, v_via);
        exit;
      exception when unique_violation then
        v_tries := v_tries + 1;
        if v_tries >= 5 then
          return jsonb_build_object('error', 'internal');
        end if;
      end;
    end loop;
  end if;
  if v_code.for_pub is not null and not v_cloud then
    perform public.asn_relay_device_key_publish_signed(v_id, v_code.for_pub, 'desktop', p_user);
  end if;
  update relay.device_codes set status = 'approved', approved_user = p_user, node_id = v_id, bell_topic = p_bell_topic,
    bind_vendor = p_vendor, bind_account = p_account where id = v_code.id;
  insert into relay.account_events (user_id, event, node)
    values (p_user, case when v_cloud then 'cloud_node_claimed' else 'device_code_approved' end, v_id);
  return jsonb_build_object('id', v_id, 'name', v_name, 'kind', case when v_cloud then 'cloud' else 'host' end,
    'bind_vendor', p_vendor, 'bind_account', p_account);
end;
$function$;
revoke all on function public.asn_device_code_approve(uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_device_code_approve(uuid, text, text, text, text, text, text, boolean) to service_role;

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
  if v_code.status in ('consumed', 'expired') then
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
  if p_key_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.nodes set key_hash = p_key_hash, last_seen_at = now()
    where id = v_code.node_id and created_via in ('device-code', 'cloud-invite') and key_hash like 'pending:%' and status = 'active';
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
