begin;

create table if not exists relay.cloud_channels (
  parent_node text not null references relay.nodes(id) on delete cascade,
  channel_key text not null check (channel_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  channel_name text not null check (char_length(channel_name) between 1 and 60 and channel_name !~ '[[:cntrl:]]'),
  is_self boolean not null default false,
  position integer not null default 0,
  joined_node text references relay.nodes(id) on delete set null,
  reported_at timestamptz not null default now(),
  primary key (parent_node, channel_key)
);
create index if not exists cloud_channels_joined_idx on relay.cloud_channels (joined_node) where joined_node is not null;
create index if not exists cloud_channels_key_idx on relay.cloud_channels (channel_key);
alter table relay.cloud_channels enable row level security;
revoke all on table relay.cloud_channels from public, anon, authenticated;

create or replace function public.asn_cloud_channels_report(p_node text, p_channels jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_count integer;
begin
  if p_node is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_n from relay.nodes where id = p_node;
  if not found or v_n.status <> 'active' or coalesce(v_n.created_via, '') <> 'cloud-invite'
     or exists (select 1 from relay.cloud_channels where joined_node = p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_channels is null or jsonb_typeof(p_channels) <> 'array' or jsonb_array_length(p_channels) > 50 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_channels) e
     where jsonb_typeof(e) <> 'object'
        or jsonb_typeof(e->'key') is distinct from 'string'
        or jsonb_typeof(e->'name') is distinct from 'string'
        or (e ? 'self' and jsonb_typeof(e->'self') not in ('boolean', 'null'))
        or (e->>'key') !~ '^[A-Za-z0-9_-]{1,64}$'
        or char_length(btrim(e->>'name')) not between 1 and 60
        or btrim(e->>'name') ~ '[[:cntrl:]]')
     or (select count(distinct e->>'key') from jsonb_array_elements(p_channels) e) <> jsonb_array_length(p_channels)
     or (select count(*) from jsonb_array_elements(p_channels) e where coalesce((e->>'self')::boolean, false)) > 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.cloud_channels c
   where c.parent_node = p_node
     and not exists (select 1 from jsonb_array_elements(p_channels) e where e->>'key' = c.channel_key)
     and not exists (select 1 from relay.nodes j where j.id = c.joined_node and j.status = 'active');
  update relay.cloud_channels c set position = 1000 + least(c.position, 1000)
   where c.parent_node = p_node
     and not exists (select 1 from jsonb_array_elements(p_channels) e where e->>'key' = c.channel_key);
  insert into relay.cloud_channels (parent_node, channel_key, channel_name, is_self, position, reported_at)
    select p_node, e->>'key', btrim(e->>'name'), coalesce((e->>'self')::boolean, false), t.ord::integer, now()
      from jsonb_array_elements(p_channels) with ordinality t(e, ord)
  on conflict (parent_node, channel_key) do update
    set channel_name = excluded.channel_name, is_self = excluded.is_self, position = excluded.position, reported_at = excluded.reported_at;
  v_count := jsonb_array_length(p_channels);
  return jsonb_build_object('ok', true, 'count', v_count);
end;
$function$;
revoke all on function public.asn_cloud_channels_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_cloud_channels_report(text, jsonb) to service_role;

create or replace function public.asn_cloud_channel_list(p_user uuid, p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_user is null or p_node is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.asn_device_code_sweep();
  if not exists (select 1 from relay.nodes where id = p_node and owner_user = p_user and status = 'active' and created_via = 'cloud-invite') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object(
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object(
          'key', c.channel_key,
          'name', c.channel_name,
          'self', c.is_self,
          'joined', case when c.is_self then null else (
            select jsonb_build_object('node', j.id, 'name', j.name, 'state', case when j.key_hash like 'pending:%' then 'waiting' else 'joined' end)
              from relay.cloud_channels c2 join relay.nodes j on j.id = c2.joined_node
             where c2.channel_key = c.channel_key and j.owner_user = p_user and j.status = 'active'
             order by j.created_at desc limit 1) end)
        order by c.position, c.channel_key)
        from relay.cloud_channels c where c.parent_node = p_node), '[]'::jsonb),
    'reported_at', (select max(reported_at) from relay.cloud_channels where parent_node = p_node));
end;
$function$;
revoke all on function public.asn_cloud_channel_list(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_cloud_channel_list(uuid, text) to service_role;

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
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') - (case when v_old.id is not null then 1 else 0 end) >= 20
     or (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') - (case when v_old.id is not null then 1 else 0 end) >= 10 then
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
revoke all on function public.asn_cloud_channel_invite(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_cloud_channel_invite(uuid, text, text, text, text, text, text) to service_role;

create or replace function public.asn_cloud_node_revoke(p_user uuid, p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_waiting text[];
begin
  perform pg_advisory_xact_lock(hashtext('cloud_channel_invite:' || p_user::text));
  update relay.nodes
     set status = 'left',
         key_hash = 'revoked:' || gen_random_uuid()::text,
         bell_topic = 'revoked-bell-' || gen_random_uuid()::text
   where id = p_node and owner_user = p_user and status = 'active' and created_via = 'cloud-invite'
     and p_user is not null;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(array_agg(c.joined_node), '{}'::text[]) into v_waiting
    from relay.cloud_channels c join relay.nodes n on n.id = c.joined_node
   where c.parent_node = p_node and n.status = 'active' and n.key_hash like 'pending:%';
  update relay.nodes
     set status = 'left',
         key_hash = 'revoked:' || gen_random_uuid()::text,
         bell_topic = 'revoked-bell-' || gen_random_uuid()::text
   where id = any(v_waiting);
  update relay.device_codes set status = 'expired' where node_id = any(v_waiting || array[p_node]) and status = 'approved';
  update relay.cloud_channels set joined_node = null where joined_node = any(v_waiting);
  insert into relay.account_events (user_id, event, node) values (p_user, 'cloud_node_revoked', p_node);
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_cloud_node_revoke(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_cloud_node_revoke(uuid, text) to service_role;

commit;
