begin;

create table if not exists relay.console_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role ~ '^[a-z][a-z_]{1,23}$'),
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);
alter table relay.console_roles enable row level security;
revoke all on relay.console_roles from public, anon, authenticated, service_role;

create table if not exists relay.console_actions (
  action text primary key check (action ~ '^[a-z][a-z0-9_]{1,39}$'),
  roles text[] not null check ('owner' = any(roles) and array_position(roles, null) is null),
  writes boolean not null
);
alter table relay.console_actions enable row level security;
revoke all on relay.console_actions from public, anon, authenticated, service_role;

create table if not exists relay.console_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null,
  action text not null,
  target text not null check (char_length(target) between 1 and 200),
  before jsonb,
  after jsonb
);
alter table relay.console_log enable row level security;
revoke all on relay.console_log from public, anon, authenticated, service_role;

create or replace function relay.console_log_append_only()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  raise exception 'console_log is append only';
end;
$function$;
revoke all on function relay.console_log_append_only() from public, anon, authenticated, service_role;
drop trigger if exists console_log_append_only on relay.console_log;
create trigger console_log_append_only before update or delete or truncate on relay.console_log
  for each statement execute function relay.console_log_append_only();

create or replace function relay.console_do_me(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select jsonb_build_object(
    'roles', (select coalesce(jsonb_agg(r.role order by r.role), '[]') from relay.console_roles r where r.user_id = p_user),
    'actions', (select coalesce(jsonb_agg(a.action order by a.action), '[]') from relay.console_actions a
      where exists (select 1 from relay.console_roles r where r.user_id = p_user and r.role = any(a.roles))));
$function$;
revoke all on function relay.console_do_me(uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function relay.console_do_log_list(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_before bigint;
  v_rows jsonb;
begin
  if p_args ? 'before_id' then
    if coalesce(p_args->>'before_id', '') !~ '^[0-9]{1,18}$' then return jsonb_build_object('error', 'bad_request'); end if;
    v_before := (p_args->>'before_id')::bigint;
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]') into v_rows from (
    select l.id, l.at, l.user_id, (select t.owner_name from relay.tenants t where t.owner_user = l.user_id) as name, l.action, l.target, l.before, l.after
      from relay.console_log l where v_before is null or l.id < v_before order by l.id desc limit 51) x;
  return jsonb_build_object('entries', case when jsonb_array_length(v_rows) > 50 then v_rows - 50 else v_rows end, 'has_more', jsonb_array_length(v_rows) > 50);
end;
$function$;
revoke all on function relay.console_do_log_list(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('me', '{owner,ops,support}', false),
  ('log_list', '{owner}', false)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

create or replace function public.asn_relay_console(p_user uuid, p_action text, p_args jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  a relay.console_actions%rowtype;
  r jsonb;
begin
  select * into a from relay.console_actions c where c.action = p_action
    and exists (select 1 from relay.console_roles o where o.user_id = p_user and o.role = any(c.roles));
  if not found then
    return jsonb_build_object('error', 'no_permission');
  end if;
  if p_args is null or jsonb_typeof(p_args) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not a.writes then
    perform set_config('transaction_read_only', 'on', true);
  end if;
  begin
    execute format('select relay.%I($1, $2)', 'console_do_' || a.action) into r using p_user, p_args;
    if r ? 'error' then
      raise exception using errcode = 'CNSL1', message = r->>'error';
    end if;
    if a.writes then
      if not (coalesce(r->>'target', '') <> '' and r ? 'before' and r ? 'after') then
        raise exception 'console action % returned no target, before or after', a.action;
      end if;
      insert into relay.console_log (user_id, action, target, before, after)
        values (p_user, a.action, r->>'target', nullif(r->'before', 'null'), nullif(r->'after', 'null'));
    end if;
  exception when sqlstate 'CNSL1' then
    return jsonb_build_object('error', sqlerrm);
  end;
  return jsonb_build_object('ok', true, 'result', case when a.writes then coalesce(r->'result', 'null') else r end);
end;
$function$;
revoke all on function public.asn_relay_console(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_console(uuid, text, jsonb) to service_role;

commit;
