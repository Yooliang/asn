begin;

alter table relay.line_identities
  add column if not exists consent_version text,
  add column if not exists consent_at timestamptz;
alter table relay.line_identities drop constraint if exists line_identities_consent_check;
alter table relay.line_identities add constraint line_identities_consent_check
  check ((consent_version is null) = (consent_at is null) and (consent_version is null or consent_version ~ '^[A-Za-z0-9._-]{1,32}$'));

drop function if exists public.asn_relay_line_identity_bind(text, uuid, text);

create or replace function public.asn_relay_line_identity_bind(p_line_user_id text, p_user_id uuid, p_auth_email text, p_consent_version text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_email text;
begin
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9a-f]{32}$' or p_user_id is null or p_auth_email is null or char_length(p_auth_email) not between 8 and 120
     or p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9._-]{1,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  insert into relay.line_identities (line_user_id, user_id, auth_email, consent_version, consent_at) values (p_line_user_id, p_user_id, p_auth_email, p_consent_version, now())
    on conflict (line_user_id) do update set last_login_at = now()
    returning user_id, auth_email into v_user, v_email;
  return jsonb_build_object('user_id', v_user, 'auth_email', v_email, 'created', v_user = p_user_id);
end;
$function$;
revoke all on function public.asn_relay_line_identity_bind(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_identity_bind(text, uuid, text, text) to service_role;

create or replace function public.asn_relay_group_invite_peek(p_code_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  i relay.person_invites%rowtype;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into i from relay.person_invites where code_hash = p_code_hash;
  if not found or i.revoked_at is not null or i.used_at is not null or i.expires_at <= now() then
    return jsonb_build_object('valid', false);
  end if;
  return jsonb_build_object('valid', true,
    'inviter_name', (select t.owner_name from relay.tenants t where t.owner_user = i.created_by_user),
    'room_name', case when i.kind = 'room' then (select r.name from relay.rooms r where r.id = i.room_id) end);
end;
$function$;
revoke all on function public.asn_relay_group_invite_peek(text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_peek(text) to service_role;

commit;
