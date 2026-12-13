begin;

alter table relay.device_codes add column if not exists client_kind text;
alter table relay.device_codes add column if not exists client_name text;
alter table relay.device_codes drop constraint if exists device_codes_client_kind_check;
alter table relay.device_codes add constraint device_codes_client_kind_check
  check (client_kind is null or client_kind = 'cloud');
alter table relay.device_codes add column if not exists bind_vendor text;
alter table relay.device_codes add column if not exists bind_account text;
alter table relay.device_codes drop constraint if exists device_codes_bind_check;
alter table relay.device_codes add constraint device_codes_bind_check
  check ((bind_vendor is null and bind_account is null)
      or (bind_vendor is not null and bind_account is not null and bind_vendor in ('claude', 'codex', 'grok') and char_length(bind_account) between 3 and 120
          and bind_account = lower(bind_account) and bind_account ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$'));
alter table relay.device_codes drop constraint if exists device_codes_client_name_check;
alter table relay.device_codes add constraint device_codes_client_name_check
  check (client_name is null or (char_length(client_name) between 1 and 40 and client_name !~ '[[:cntrl:]]'));

create or replace function relay.asn_device_code_sweep()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
         bell_topic = 'revoked-bell-' || gen_random_uuid()::text
    where created_via in ('device-code', 'cloud-invite') and key_hash like 'pending:%'
      and id in (select node_id from relay.device_codes where status = 'approved' and expires_at <= now());
  update relay.device_codes set status = 'expired' where status in ('pending', 'approved') and expires_at <= now();
  delete from relay.device_codes where expires_at < now() - interval '1 day';
  delete from relay.device_code_attempts where at < now() - interval '1 day';
end;
$function$;
revoke all on function relay.asn_device_code_sweep() from public, anon, authenticated;

drop function if exists public.asn_device_code_start(text, text, text, integer);
create or replace function public.asn_device_code_start(p_ip_hash text, p_device_hash text, p_user_hash text, p_interval integer default 5,
  p_kind text default null, p_label text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_exp timestamptz;
  v_int integer := least(greatest(coalesce(p_interval, 5), 2), 30);
  v_label text := nullif(btrim(p_label), '');
begin
  if p_ip_hash is null or p_device_hash is null or p_user_hash is null
     or (p_kind is not null and p_kind <> 'cloud')
     or (v_label is not null and (char_length(v_label) > 40 or v_label ~ '[[:cntrl:]]')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.asn_device_code_sweep();
  if (select count(*) from relay.device_codes where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s, client_kind, client_name, expires_at)
      values (p_device_hash, p_user_hash, p_ip_hash, v_int, p_kind, v_label,
        now() + case when p_kind = 'cloud' then interval '10 minutes' else interval '15 minutes' end)
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp, 'interval', v_int);
end;
$function$;
revoke all on function public.asn_device_code_start(text, text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_start(text, text, text, integer, text, text) to service_role;

create or replace function public.asn_device_code_peek(p_user uuid, p_user_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_code relay.device_codes%rowtype;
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
  return jsonb_build_object(
    'kind', coalesce(v_code.client_kind, 'host'),
    'name', v_code.client_name,
    'age_s', greatest(floor(extract(epoch from now() - v_code.created_at)), 0)::integer);
end;
$function$;
revoke all on function public.asn_device_code_peek(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_peek(uuid, text) to service_role;

drop function if exists public.asn_device_code_approve(uuid, text, text, text, text);
create or replace function public.asn_device_code_approve(p_user uuid, p_user_hash text, p_node_id text, p_name text, p_bell_topic text,
  p_vendor text default null, p_account text default null)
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
begin
  if p_user is null or p_user_hash is null or p_bell_topic is null
     or (v_name is not null and (char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]'))
     or (v_id is not null and v_id !~ '^[A-Za-z0-9_-]{1,32}$')
     or ((p_vendor is null) <> (p_account is null))
     or (p_vendor is not null and (p_vendor not in ('claude', 'codex', 'grok') or char_length(p_account) not between 3 and 120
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
  v_cloud := coalesce(v_code.client_kind = 'cloud', false);
  if p_vendor is not null and not v_cloud then
    return jsonb_build_object('error', 'bad_request');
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
  update relay.device_codes set status = 'approved', approved_user = p_user, node_id = v_id, bell_topic = p_bell_topic,
    bind_vendor = p_vendor, bind_account = p_account where id = v_code.id;
  insert into relay.account_events (user_id, event, node)
    values (p_user, case when v_cloud then 'cloud_node_claimed' else 'device_code_approved' end, v_id);
  return jsonb_build_object('id', v_id, 'name', v_name, 'kind', case when v_cloud then 'cloud' else 'host' end,
    'bind_vendor', p_vendor, 'bind_account', p_account);
end;
$function$;
revoke all on function public.asn_device_code_approve(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_approve(uuid, text, text, text, text, text, text) to service_role;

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
