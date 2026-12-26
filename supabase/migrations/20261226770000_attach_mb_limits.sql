begin;

alter table relay.site_limits drop constraint if exists site_limits_key_check;
alter table relay.site_limits drop constraint if exists site_limits_value_check;
alter table relay.site_limits add constraint site_limits_value_check check (
  (key in ('node_cap_total', 'node_cap_cloud') and value between 1 and 1000)
  or (key in ('attach_mb_total', 'attach_mb_ai') and value between 1 and 102400)
);
alter table relay.account_limits drop constraint if exists account_limits_key_check;
alter table relay.account_limits drop constraint if exists account_limits_value_check;
alter table relay.account_limits add constraint account_limits_value_check check (
  (key in ('node_cap_total', 'node_cap_cloud') and value between 1 and 1000)
  or (key in ('attach_mb_total', 'attach_mb_ai') and value between 1 and 102400)
);

insert into relay.site_limits (key, value) values ('attach_mb_total', 500), ('attach_mb_ai', 300)
on conflict do nothing;

create or replace function relay.attach_mb_total(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select a.value from relay.account_limits a where a.user_id = p_user and a.key = 'attach_mb_total'),
    (select s.value from relay.site_limits s where s.key = 'attach_mb_total'),
    500)
$function$;
revoke all on function relay.attach_mb_total(uuid) from public, anon, authenticated;
grant execute on function relay.attach_mb_total(uuid) to service_role;

create or replace function relay.attach_mb_ai(p_user uuid) returns integer
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select a.value from relay.account_limits a where a.user_id = p_user and a.key = 'attach_mb_ai'),
    (select s.value from relay.site_limits s where s.key = 'attach_mb_ai'),
    300)
$function$;
revoke all on function relay.attach_mb_ai(uuid) from public, anon, authenticated;
grant execute on function relay.attach_mb_ai(uuid) to service_role;

create or replace function public.asn_relay_attach_init(
  p_node text, p_kind text, p_mime text, p_name text, p_bytes integer, p_width integer, p_height integer,
  p_thumb text, p_sha256 text, p_quota_bytes bigint default null, p_quota_count integer default null,
  p_signed_user uuid default null, p_ai_quota_bytes bigint default null, p_ai_quota_count integer default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_owner uuid;
  v_id uuid := gen_random_uuid();
  v_used bigint;
  v_count integer;
  v_ai_used bigint;
  v_ai_count integer;
  v_recent integer;
  v_path text;
  v_expires timestamptz;
  v_kind text;
  v_quota_bytes bigint;
  v_ai_quota_bytes bigint;
begin
  if p_quota_count is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id, owner_user into v_tenant, v_owner from relay.nodes where id = p_node and status = 'active';
  if v_tenant is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_kind := case when p_signed_user is not null and public.asn_user_owns_node(p_signed_user, p_node)
                 then 'owner' else 'agent' end;
  select count(*) into v_recent from relay.attachments
    where owner_node = p_node and created_at > now() - interval '1 minute';
  if v_recent >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_quota_bytes := relay.attach_mb_total(v_owner)::bigint * 1048576;
  v_ai_quota_bytes := relay.attach_mb_ai(v_owner)::bigint * 1048576;
  select coalesce(sum(bytes), 0), count(*),
         coalesce(sum(bytes) filter (where sender_kind = 'agent'), 0),
         count(*) filter (where sender_kind = 'agent')
    into v_used, v_count, v_ai_used, v_ai_count
    from relay.attachments
    where owner_node = p_node and removed_at is null and status in ('pending', 'ready') and expires_at > now();
  if v_used + p_bytes > v_quota_bytes or v_count + 1 > p_quota_count then
    return jsonb_build_object('error', 'quota_exceeded', 'scope', 'device', 'used_bytes', v_used, 'used_count', v_count,
      'quota_bytes', v_quota_bytes);
  end if;
  if v_kind = 'agent'
     and (v_ai_used + p_bytes > v_ai_quota_bytes
       or (p_ai_quota_count is not null and v_ai_count + 1 > p_ai_quota_count)) then
    return jsonb_build_object('error', 'quota_exceeded', 'scope', 'agent', 'used_bytes', v_ai_used, 'used_count', v_ai_count,
      'quota_bytes', v_quota_bytes, 'ai_quota_bytes', v_ai_quota_bytes);
  end if;
  v_path := v_tenant::text || '/' || p_node || '/' || v_id::text || case p_mime when 'image/webp' then '.webp' else '.bin' end;
  insert into relay.attachments (id, tenant_id, owner_node, kind, mime, name, bytes, width, height, thumb, sha256, storage_path, sender_kind)
    values (v_id, v_tenant, p_node, p_kind, p_mime, p_name, p_bytes, p_width, p_height, p_thumb, p_sha256, v_path, v_kind)
    returning expires_at into v_expires;
  return jsonb_build_object('id', v_id, 'path', v_path, 'expires_at', v_expires);
end;
$function$;

revoke all on function public.asn_relay_attach_init(text, text, text, text, integer, integer, integer, text, text, bigint, integer, uuid, bigint, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_attach_init(text, text, text, text, integer, integer, integer, text, text, bigint, integer, uuid, bigint, integer) to service_role;

create or replace function public.asn_relay_limit_set(p_key text, p_value integer, p_user uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_max integer := case
    when p_key in ('node_cap_total', 'node_cap_cloud') then 1000
    when p_key in ('attach_mb_total', 'attach_mb_ai') then 102400
  end;
begin
  if v_max is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_value is not null and p_value not between 1 and v_max then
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
