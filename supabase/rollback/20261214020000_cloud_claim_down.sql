begin;

update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
       bell_topic = 'revoked-bell-' || gen_random_uuid()::text
  where created_via = 'cloud-invite' and key_hash like 'pending:%';

drop function if exists public.asn_device_code_peek(uuid, text);
drop function if exists public.asn_device_code_start(text, text, text, integer, text, text);

create or replace function public.asn_device_code_start(p_ip_hash text, p_device_hash text, p_user_hash text, p_interval integer default 5)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_exp timestamptz;
  v_int integer := least(greatest(coalesce(p_interval, 5), 2), 30);
begin
  if p_ip_hash is null or p_device_hash is null or p_user_hash is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.asn_device_code_sweep();
  if (select count(*) from relay.device_codes where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s)
      values (p_device_hash, p_user_hash, p_ip_hash, v_int)
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp, 'interval', v_int);
end;
$function$;
revoke all on function public.asn_device_code_start(text, text, text, integer) from public, anon, authenticated;
grant execute on function public.asn_device_code_start(text, text, text, integer) to service_role;

drop function if exists public.asn_device_code_approve(uuid, text, text, text, text, text, text);
create or replace function public.asn_device_code_approve(p_user uuid, p_user_hash text, p_node_id text, p_name text, p_bell_topic text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_code relay.device_codes%rowtype;
  v_name text := btrim(p_name);
  v_id text := nullif(btrim(p_node_id), '');
  v_tries int := 0;
begin
  if p_user is null or p_user_hash is null or p_bell_topic is null
     or v_name is null or char_length(v_name) not between 1 and 40 or v_name ~ '[[:cntrl:]]'
     or (v_id is not null and v_id !~ '^[A-Za-z0-9_-]{1,32}$') then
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
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  if v_id is not null then
    if (v_t.id_prefix is not null and left(v_id, char_length(v_t.id_prefix)) <> v_t.id_prefix)
       or (v_t.id_prefix is null and v_id ~ '^t[0-9]+-') then
      return jsonb_build_object('error', 'bad_id_prefix', 'prefix', v_t.id_prefix);
    end if;
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, 'other', 'member', false, v_name, 'active', null, v_t.id, p_user, 'device-code');
    exception when unique_violation then
      return jsonb_build_object('error', 'id_taken');
    end;
  else
    loop
      v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
      begin
        insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
          values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, 'other', 'member', false, v_name, 'active', null, v_t.id, p_user, 'device-code');
        exit;
      exception when unique_violation then
        v_tries := v_tries + 1;
        if v_tries >= 5 then
          return jsonb_build_object('error', 'internal');
        end if;
      end;
    end loop;
  end if;
  update relay.device_codes set status = 'approved', approved_user = p_user, node_id = v_id, bell_topic = p_bell_topic where id = v_code.id;
  insert into relay.account_events (user_id, event, node) values (p_user, 'device_code_approved', v_id);
  return jsonb_build_object('id', v_id, 'name', v_name);
end;
$function$;
revoke all on function public.asn_device_code_approve(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_approve(uuid, text, text, text, text) to service_role;

create or replace function public.asn_device_code_poll(p_device_hash text, p_key_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_code relay.device_codes%rowtype;
  v_slow boolean;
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
    where id = v_code.node_id and created_via = 'device-code' and key_hash like 'pending:%' and status = 'active';
  if not found then
    return jsonb_build_object('status', 'expired');
  end if;
  update relay.device_codes set status = 'consumed' where id = v_code.id;
  return jsonb_build_object('status', 'approved', 'id', v_code.node_id, 'bell_topic', v_code.bell_topic);
end;
$function$;
revoke all on function public.asn_device_code_poll(text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_poll(text, text) to service_role;

create or replace function relay.asn_device_code_sweep()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
         bell_topic = 'revoked-bell-' || gen_random_uuid()::text
    where created_via = 'device-code' and key_hash like 'pending:%'
      and id in (select node_id from relay.device_codes where status = 'approved' and expires_at <= now());
  update relay.device_codes set status = 'expired' where status in ('pending', 'approved') and expires_at <= now();
  delete from relay.device_codes where expires_at < now() - interval '1 day';
  delete from relay.device_code_attempts where at < now() - interval '1 day';
end;
$function$;
revoke all on function relay.asn_device_code_sweep() from public, anon, authenticated;

alter table relay.device_codes drop constraint if exists device_codes_bind_check;
alter table relay.device_codes drop column if exists bind_account;
alter table relay.device_codes drop column if exists bind_vendor;
alter table relay.device_codes drop constraint if exists device_codes_client_name_check;
alter table relay.device_codes drop constraint if exists device_codes_client_kind_check;
alter table relay.device_codes drop column if exists client_name;
alter table relay.device_codes drop column if exists client_kind;

commit;
