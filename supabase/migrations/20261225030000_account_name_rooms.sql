begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.asn_account_name(p_user uuid, p_name text DEFAULT NULL::text, p_default text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t relay.tenants%rowtype;
  v_new text;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_t from relay.tenants where owner_user = p_user;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_name is not null then
    v_new := btrim(p_name);
    if char_length(v_new) not between 1 and 40 or v_new ~ '[[:cntrl:]]' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  elsif v_t.owner_name = '朋友' and nullif(btrim(coalesce(p_default, '')), '') is not null then
    v_new := left(btrim(p_default), 40);
  end if;
  if v_new is not null and v_new is distinct from v_t.owner_name then
    update relay.tenants set owner_name = v_new where id = v_t.id;
    update relay.room_members set display_name = v_new
     where user_id = p_user and member = '~u:' || p_user::text and display_name = v_t.owner_name;
    v_t.owner_name := v_new;
  end if;
  return jsonb_build_object('name', v_t.owner_name);
end;
$function$;
revoke all on function public.asn_account_name(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_account_name(uuid, text, text) to service_role;

update relay.room_members m set display_name = t.owner_name
  from relay.tenants t
 where t.owner_user = m.user_id and m.member = '~u:' || m.user_id::text
   and nullif(btrim(t.owner_name), '') is not null and t.owner_name <> '朋友' and m.display_name is distinct from t.owner_name;

commit;
