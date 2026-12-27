begin;

drop function if exists public.asn_relay_group_invite_peek(text);
drop function if exists public.asn_relay_line_identity_bind(text, uuid, text, text);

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

alter table relay.line_identities drop constraint if exists line_identities_consent_check;
alter table relay.line_identities drop column if exists consent_at;
alter table relay.line_identities drop column if exists consent_version;

commit;
