begin;
set local lock_timeout = '5s';

create table if not exists relay.web_ledger_keys (
  web_session uuid primary key references relay.web_sessions (id) on delete cascade,
  key_id uuid not null default gen_random_uuid(),
  secret text not null,
  created_at timestamptz not null default now(),
  constraint web_ledger_keys_secret_check check (secret ~ '^[A-Za-z0-9_-]{43}$')
);
alter table relay.web_ledger_keys enable row level security;
revoke all on relay.web_ledger_keys from public, anon, authenticated;

create or replace function public.asn_relay_web_ledger_key(p_user uuid, p_session uuid, p_secret text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_s relay.web_sessions%rowtype;
  v_n relay.nodes%rowtype;
  v_k relay.web_ledger_keys%rowtype;
begin
  if p_user is null or p_session is null or p_secret is null or p_secret !~ '^[A-Za-z0-9_-]{43}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select * into v_s from relay.web_sessions where session_id = p_session and user_id = p_user and signed_out_at is null;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_n from relay.nodes where id = v_s.node_id;
  if not found or v_n.kind is distinct from 'web' or v_n.status <> 'active' or v_n.tenant_id is null
     or not exists (select 1 from relay.tenants t where t.id = v_n.tenant_id and t.status = 'active')
     or not public.asn_user_owns_node(p_user, v_n.id) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if relay.web_pin_held(p_user) and v_s.opened_at is null then
    return jsonb_build_object('error', 'locked');
  end if;
  insert into relay.web_ledger_keys (web_session, secret) values (v_s.id, p_secret) on conflict (web_session) do nothing;
  select * into v_k from relay.web_ledger_keys where web_session = v_s.id;
  return jsonb_build_object('id', v_k.key_id, 'key', v_k.secret);
end;
$function$;
revoke all on function public.asn_relay_web_ledger_key(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_web_ledger_key(uuid, uuid, text) to service_role;

create or replace function relay.web_ledger_key_drop() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  delete from relay.web_ledger_keys where web_session = new.id;
  return null;
end;
$function$;
revoke all on function relay.web_ledger_key_drop() from public, anon, authenticated;
drop trigger if exists web_sessions_drop_ledger_key on relay.web_sessions;
create trigger web_sessions_drop_ledger_key after update of signed_out_at on relay.web_sessions
  for each row when (new.signed_out_at is not null) execute function relay.web_ledger_key_drop();

create or replace function relay.tenant_off_drop_ledger_keys() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  perform pg_advisory_xact_lock(hashtext('web_touch:' || new.owner_user::text));
  delete from relay.web_ledger_keys k using relay.web_sessions s, relay.nodes n
   where s.id = k.web_session and n.id = s.node_id and n.tenant_id = new.id;
  return null;
end;
$function$;
revoke all on function relay.tenant_off_drop_ledger_keys() from public, anon, authenticated;
drop trigger if exists tenants_off_drop_ledger_keys on relay.tenants;
create trigger tenants_off_drop_ledger_keys after update of status on relay.tenants
  for each row when (old.status = 'active' and new.status <> 'active') execute function relay.tenant_off_drop_ledger_keys();

commit;
