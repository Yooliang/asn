begin;

create table if not exists relay.site_limits (
  key text primary key,
  value integer not null,
  constraint site_limits_key_check check (key in ('node_cap_total', 'node_cap_cloud')),
  constraint site_limits_value_check check (value between 1 and 1000)
);
create table if not exists relay.account_limits (
  user_id uuid not null,
  key text not null,
  value integer not null,
  primary key (user_id, key),
  constraint account_limits_key_check check (key in ('node_cap_total', 'node_cap_cloud')),
  constraint account_limits_value_check check (value between 1 and 1000)
);
alter table relay.site_limits enable row level security;
alter table relay.account_limits enable row level security;
revoke all on relay.site_limits from public, anon, authenticated;
revoke all on relay.account_limits from public, anon, authenticated;

insert into relay.site_limits (key, value) values ('node_cap_total', 40), ('node_cap_cloud', 30)
on conflict do nothing;

create or replace function relay.node_cap_total(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select a.value from relay.account_limits a where a.user_id = p_user and a.key = 'node_cap_total'),
    (select s.value from relay.site_limits s where s.key = 'node_cap_total'),
    40)
$function$;
revoke all on function relay.node_cap_total(uuid) from public, anon, authenticated;
grant execute on function relay.node_cap_total(uuid) to service_role;

create or replace function relay.node_cap_cloud(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select a.value from relay.account_limits a where a.user_id = p_user and a.key = 'node_cap_cloud'),
    (select s.value from relay.site_limits s where s.key = 'node_cap_cloud'),
    30)
$function$;
revoke all on function relay.node_cap_cloud(uuid) from public, anon, authenticated;
grant execute on function relay.node_cap_cloud(uuid) to service_role;

create or replace function public.asn_node_create(p_user uuid, p_name text, p_machine text, p_device_id text, p_key_hash text, p_bell_topic text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_old relay.nodes%rowtype;
  v_name text := btrim(p_name);
  v_machine text := btrim(p_machine);
  v_id text;
  v_tries int := 0;
begin
  if v_name is null or char_length(v_name) not between 1 and 40 or v_name ~ '[[:cntrl:]]'
     or v_machine is null or char_length(v_machine) not between 1 and 40 or v_machine ~ '[[:cntrl:]]'
     or p_device_id is null or p_device_id !~ '^[A-Za-z0-9_-]{16,64}$'
     or p_key_hash is null or p_bell_topic is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;

  select * into v_old from relay.nodes where owner_user = p_user and device_id = p_device_id for update;
  if found then
    update relay.nodes set key_hash = p_key_hash, bell_topic = p_bell_topic, status = 'active', name = case when v_old.name_by_owner then v_old.name else v_name end, machine = v_machine, last_seen_at = now()
      where id = v_old.id;
    insert into relay.account_events (user_id, event, node, detail) values (p_user, 'node_rekeyed', v_old.id, jsonb_build_object('via', 'device_id'));
    return jsonb_build_object('id', v_old.id, 'bell_topic', p_bell_topic, 'rotated', true);
  end if;

  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= relay.node_cap_total(p_user) then
    return jsonb_build_object('error', 'too_many');
  end if;

  loop
    v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, device_id, created_via)
        values (v_id, v_name, p_key_hash, p_bell_topic, 'other', 'member', false, v_machine, 'active', now(), v_t.id, p_user, p_device_id, 'login-device');
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        return jsonb_build_object('error', 'internal');
      end if;
    end;
  end loop;
  insert into relay.account_events (user_id, event, node) values (p_user, 'node_created', v_id);
  return jsonb_build_object('id', v_id, 'bell_topic', p_bell_topic, 'rotated', false);
end;
$function$;

create or replace function public.asn_cloud_node_create(p_user uuid, p_name text, p_key_hash text, p_bell_topic text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_name text := btrim(p_name);
  v_id text;
  v_tries int := 0;
begin
  if p_user is null or v_name is null or char_length(v_name) not between 1 and 40 or v_name ~ '[[:cntrl:]]'
     or p_key_hash is null or p_bell_topic is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= relay.node_cap_total(p_user)
     or (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') >= relay.node_cap_cloud(p_user) then
    return jsonb_build_object('error', 'too_many');
  end if;
  loop
    v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, p_key_hash, p_bell_topic, 'cloud', 'member', false, '雲端代理', 'active', null, v_t.id, p_user, 'cloud-invite');
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        return jsonb_build_object('error', 'internal');
      end if;
    end;
  end loop;
  insert into relay.account_events (user_id, event, node) values (p_user, 'cloud_node_created', v_id);
  return jsonb_build_object('id', v_id, 'name', v_name);
end;
$function$;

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
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= relay.node_cap_total(p_user)
     or (v_cloud and (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') >= relay.node_cap_cloud(p_user)) then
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

create or replace function public.asn_cloud_channel_invite(p_user uuid, p_node text, p_channel text, p_label text,
  p_device_hash text, p_spare_hash text, p_bell_topic text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_row relay.cloud_channels%rowtype;
  v_name text := nullif(btrim(p_label), '');
  v_old relay.nodes%rowtype;
  v_id text;
  v_tries integer := 0;
  v_exp timestamptz;
begin
  if p_user is null or p_node is null or p_channel is null or p_device_hash is null or p_spare_hash is null or p_bell_topic is null
     or v_name is null or char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('cloud_channel_invite:' || p_user::text));
  perform relay.asn_device_code_sweep();
  if not exists (select 1 from relay.nodes where id = p_node and owner_user = p_user and status = 'active' and created_via = 'cloud-invite') then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_row from relay.cloud_channels where parent_node = p_node and channel_key = p_channel for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.is_self then
    return jsonb_build_object('error', 'self');
  end if;
  select j.* into v_old from relay.cloud_channels c2 join relay.nodes j on j.id = c2.joined_node
   where c2.channel_key = p_channel and j.owner_user = p_user and j.status = 'active'
   order by j.created_at desc limit 1;
  if found and v_old.key_hash not like 'pending:%' then
    return jsonb_build_object('error', 'already_joined', 'name', v_old.name);
  end if;
  if (select count(*) from relay.account_events where user_id = p_user and event = 'cloud_channel_invited' and at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') - (case when v_old.id is not null then 1 else 0 end) >= relay.node_cap_total(p_user)
     or (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') - (case when v_old.id is not null then 1 else 0 end) >= relay.node_cap_cloud(p_user) then
    return jsonb_build_object('error', 'too_many');
  end if;
  loop
    v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, 'cloud', 'member', false, '雲端代理', 'active', null, v_t.id, p_user, 'cloud-invite');
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        return jsonb_build_object('error', 'internal');
      end if;
    end;
  end loop;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s, status, approved_user, node_id, bell_topic, client_kind, client_name, expires_at)
      values (p_device_hash, p_spare_hash, 'cloud-channel-invite', 5, 'approved', p_user, v_id, p_bell_topic, 'cloud', v_name, now() + interval '10 minutes')
      returning expires_at into v_exp;
  exception when unique_violation then
    delete from relay.nodes where id = v_id;
    return jsonb_build_object('error', 'collision');
  end;
  if v_old.id is not null then
    update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
           bell_topic = 'revoked-bell-' || gen_random_uuid()::text
     where id = v_old.id;
    update relay.device_codes set status = 'expired' where node_id = v_old.id and status = 'approved';
    update relay.cloud_channels set joined_node = null where joined_node = v_old.id;
  end if;
  update relay.cloud_channels set joined_node = v_id where parent_node = p_node and channel_key = p_channel;
  insert into relay.account_events (user_id, event, node, detail)
    values (p_user, 'cloud_channel_invited', v_id, jsonb_build_object('parent', p_node));
  return jsonb_build_object('id', v_id, 'name', v_name, 'expires_at', v_exp);
end;
$function$;

drop function relay.node_cap_total();
drop function relay.node_cap_cloud();

create or replace function public.asn_relay_limit_set(p_key text, p_value integer, p_user uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_key is null or p_key not in ('node_cap_total', 'node_cap_cloud') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_value is not null and p_value not between 1 and 1000 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null then
    if p_value is null then
      return jsonb_build_object('error', 'bad_request');
    end if;
    insert into relay.site_limits (key, value) values (p_key, p_value)
      on conflict (key) do update set value = excluded.value;
  elsif p_value is null then
    delete from relay.account_limits where user_id = p_user and key = p_key;
  else
    insert into relay.account_limits (user_id, key, value) values (p_user, p_key, p_value)
      on conflict (user_id, key) do update set value = excluded.value;
  end if;
  insert into relay.account_events (user_id, event, node, detail)
    values (p_user, 'limit_set', null, jsonb_build_object('key', p_key, 'value', p_value, 'scope', case when p_user is null then 'site' else 'account' end));
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_limit_set(text, integer, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_limit_set(text, integer, uuid) to service_role;

commit;
