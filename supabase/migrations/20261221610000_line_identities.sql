begin;

create table if not exists relay.line_identities (
  line_user_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  auth_email text not null,
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now(),
  constraint line_identities_user_key unique (user_id),
  constraint line_identities_email_key unique (auth_email),
  constraint line_identities_line_check check (line_user_id ~ '^U[0-9a-f]{32}$')
);
alter table relay.line_identities enable row level security;
revoke all on relay.line_identities from public, anon, authenticated;

create table if not exists relay.line_login_hits (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  line_hash text,
  at timestamptz not null default now(),
  constraint line_login_hits_ip_check check (ip_hash ~ '^[0-9a-f]{64}$'),
  constraint line_login_hits_line_check check (line_hash is null or line_hash ~ '^[0-9a-f]{64}$')
);
create index if not exists line_login_hits_ip_idx on relay.line_login_hits (ip_hash, at);
create index if not exists line_login_hits_line_idx on relay.line_login_hits (line_hash, at) where line_hash is not null;
alter table relay.line_login_hits enable row level security;
revoke all on relay.line_login_hits from public, anon, authenticated;

create or replace function public.asn_relay_line_login_hit(p_ip_hash text, p_line_hash text, p_ip_max integer, p_line_max integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' or (p_line_hash is not null and p_line_hash !~ '^[0-9a-f]{64}$')
     or p_ip_max is null or p_ip_max < 1 or p_line_max is null or p_line_max < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.line_login_hits where at < now() - interval '1 hour';
  insert into relay.line_login_hits (ip_hash, line_hash) values (p_ip_hash, p_line_hash);
  if (select count(*) from relay.line_login_hits where ip_hash = p_ip_hash and at > now() - interval '1 hour') > p_ip_max then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if p_line_hash is not null
     and (select count(*) from relay.line_login_hits where line_hash = p_line_hash and at > now() - interval '1 hour') > p_line_max then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_line_login_hit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_line_login_hit(text, text, integer, integer) to service_role;

create or replace function public.asn_relay_line_identity_find(p_line_user_id text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_email text;
begin
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.line_identities set last_login_at = now() where line_user_id = p_line_user_id returning user_id, auth_email into v_user, v_email;
  return jsonb_build_object('user_id', v_user, 'auth_email', v_email);
end;
$function$;
revoke all on function public.asn_relay_line_identity_find(text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_identity_find(text) to service_role;

create or replace function public.asn_relay_line_identity_bind(p_line_user_id text, p_user_id uuid, p_auth_email text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_email text;
begin
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' or p_user_id is null or p_auth_email is null or char_length(p_auth_email) not between 8 and 120 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  insert into relay.line_identities (line_user_id, user_id, auth_email) values (p_line_user_id, p_user_id, p_auth_email)
    on conflict (line_user_id) do update set last_login_at = now()
    returning user_id, auth_email into v_user, v_email;
  return jsonb_build_object('user_id', v_user, 'auth_email', v_email, 'created', v_user = p_user_id);
end;
$function$;
revoke all on function public.asn_relay_line_identity_bind(text, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_identity_bind(text, uuid, text) to service_role;

create or replace function public.asn_relay_line_identity_unbind(p_user_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n integer;
begin
  if p_user_id is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.line_identities where user_id = p_user_id;
  get diagnostics v_n = row_count;
  return jsonb_build_object('removed', v_n);
end;
$function$;
revoke all on function public.asn_relay_line_identity_unbind(uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_line_identity_unbind(uuid) to service_role;

commit;
