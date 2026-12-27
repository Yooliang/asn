begin;

set local lock_timeout = '5s';

create table if not exists relay.account_projects (
  tenant_id uuid primary key references relay.tenants(id) on delete cascade,
  value jsonb not null,
  rev bigint not null,
  at bigint not null,
  constraint account_projects_rev_check check (rev between 1 and 9007199254740991)
);
alter table relay.account_projects enable row level security;
revoke all on relay.account_projects from public, anon, authenticated;

create or replace function relay.project_num_ok(p_v jsonb, p_min numeric)
 returns boolean language sql immutable set search_path to ''
as $function$
  select coalesce(case when jsonb_typeof(p_v) = 'number'
    then (p_v #>> '{}')::numeric between p_min and 9007199254740991 and (p_v #>> '{}')::numeric = trunc((p_v #>> '{}')::numeric)
  end, false);
$function$;

create or replace function relay.projects_ok(p_v jsonb)
 returns boolean language plpgsql immutable set search_path to ''
as $function$
declare
  c_id constant text := '^[a-z0-9]{6,16}$';
  c_ctrl constant text := '[\x01-\x1f\x7f]';
begin
  if p_v is null or jsonb_typeof(p_v) <> 'object'
     or jsonb_typeof(p_v -> 'projects') is distinct from 'array'
     or jsonb_typeof(p_v -> 'removed') is distinct from 'array'
     or jsonb_typeof(p_v -> 'members') is distinct from 'array'
     or not relay.project_num_ok(p_v -> 'rev', 0) then
    return false;
  end if;
  if jsonb_array_length(p_v -> 'projects') > 30 or jsonb_array_length(p_v -> 'removed') > 100 or jsonb_array_length(p_v -> 'members') > 400 then
    return false;
  end if;
  return not exists (
    select 1 from jsonb_array_elements(p_v -> 'projects') e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'id') is distinct from 'string' or (e ->> 'id') !~ c_id
       or jsonb_typeof(e -> 'name') is distinct from 'string' or char_length(e ->> 'name') not between 1 and 20 or (e ->> 'name') ~ c_ctrl
       or not relay.project_num_ok(e -> 'born', 1) or not relay.project_num_ok(e -> 'at', 1)
  ) and not exists (
    select 1 from jsonb_array_elements(p_v -> 'removed') e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'id') is distinct from 'string' or (e ->> 'id') !~ c_id
       or not relay.project_num_ok(e -> 'at', 1)
       or (e ? 'into' and (jsonb_typeof(e -> 'into') <> 'string' or (e ->> 'into') !~ c_id))
  ) and not exists (
    select 1 from jsonb_array_elements(p_v -> 'members') e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'chat') is distinct from 'string' or char_length(e ->> 'chat') not between 1 and 200 or (e ->> 'chat') ~ c_ctrl
       or jsonb_typeof(e -> 'project') is distinct from 'string' or ((e ->> 'project') <> '' and (e ->> 'project') !~ c_id)
       or not relay.project_num_ok(e -> 'at', 1)
  );
end;
$function$;

create or replace function public.asn_account_projects(p_user uuid, p_projects jsonb default null, p_have bigint default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_cur relay.account_projects%rowtype;
  v_new jsonb;
  v_rev bigint;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  c_max constant int := 131072;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;

  if p_projects is null or p_projects = 'null'::jsonb then
    select id into v_tenant from relay.tenants where owner_user = p_user;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    select * into v_cur from relay.account_projects where tenant_id = v_tenant;
    if not found then
      return jsonb_build_object('projects', null, 'owner', v_tenant);
    end if;
    if p_have = v_cur.at then
      return jsonb_build_object('projects', null, 'owner', v_tenant, 'same', true);
    end if;
    return jsonb_build_object('projects', v_cur.value || jsonb_build_object('rev', v_cur.rev, 'at', v_cur.at), 'owner', v_tenant);
  end if;

  if not relay.projects_ok(p_projects) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_rev := (p_projects ->> 'rev')::numeric::bigint;
  v_new := jsonb_build_object(
    'projects', (select coalesce(jsonb_agg(jsonb_build_object('id', e -> 'id', 'name', e -> 'name', 'born', e -> 'born', 'at', e -> 'at') order by o), '[]'::jsonb) from jsonb_array_elements(p_projects -> 'projects') with ordinality as t(e, o)),
    'removed', (select coalesce(jsonb_agg(jsonb_build_object('id', e -> 'id', 'at', e -> 'at') || case when e ? 'into' then jsonb_build_object('into', e -> 'into') else '{}'::jsonb end order by o), '[]'::jsonb) from jsonb_array_elements(p_projects -> 'removed') with ordinality as t(e, o)),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('chat', e -> 'chat', 'project', e -> 'project', 'at', e -> 'at') order by o), '[]'::jsonb) from jsonb_array_elements(p_projects -> 'members') with ordinality as t(e, o)));

  select id into v_tenant from relay.tenants where owner_user = p_user for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_cur from relay.account_projects where tenant_id = v_tenant;
  if found then
    if v_cur.value = v_new then
      return jsonb_build_object('projects', v_cur.value || jsonb_build_object('rev', v_cur.rev, 'at', v_cur.at));
    end if;
    if v_rev <> v_cur.rev + 1 then
      return jsonb_build_object('projects', v_cur.value || jsonb_build_object('rev', v_cur.rev, 'at', v_cur.at), 'stale', true);
    end if;
    if v_now - v_cur.at < 2000 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
  elsif v_rev < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if octet_length(v_new::text) > c_max then
    return jsonb_build_object('error', 'too_large');
  end if;

  insert into relay.account_projects as a (tenant_id, value, rev, at) values (v_tenant, v_new, v_rev, v_now)
  on conflict (tenant_id) do update set value = excluded.value, rev = excluded.rev, at = excluded.at;
  return jsonb_build_object('projects', v_new || jsonb_build_object('rev', v_rev, 'at', v_now));
end;
$function$;

revoke all on function relay.project_num_ok(jsonb, numeric) from public, anon, authenticated;
revoke all on function relay.projects_ok(jsonb) from public, anon, authenticated;
revoke all on function public.asn_account_projects(uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.asn_account_projects(uuid, jsonb, bigint) to service_role;

commit;
