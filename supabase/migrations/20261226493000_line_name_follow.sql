begin;

set local lock_timeout = '5s';

alter table relay.line_identities add column if not exists line_name text;

update relay.line_identities i
   set line_name = nullif(btrim(left(btrim(to_jsonb(u) -> 'raw_user_meta_data' ->> 'full_name'), 40)), '')
  from auth.users u
 where u.id = i.user_id and i.line_name is null;

create or replace function public.asn_relay_line_name_follow(p_user_id uuid, p_line_name text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_new text := nullif(btrim(left(btrim(p_line_name), 40)), '');
  v_last text;
  v_now text;
begin
  if p_user_id is null or v_new ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select i.line_name into v_last from relay.line_identities i where i.user_id = p_user_id for update;
  if not found or v_new is null then
    return jsonb_build_object('changed', false);
  end if;
  select btrim(t.owner_name) into v_now from relay.tenants t where t.owner_user = p_user_id for update;
  if not found then
    return jsonb_build_object('changed', false);
  end if;
  if v_now = v_last or (v_last is null and v_now in (v_new, '朋友')) then
    update relay.room_members m set display_name = v_new
     where m.user_id = p_user_id and m.member = '~u:' || p_user_id::text and btrim(m.display_name) = v_now and v_new <> v_now;
    update relay.tenants t set owner_name = v_new where t.owner_user = p_user_id and v_new <> v_now;
    update relay.line_identities i set line_name = v_new where i.user_id = p_user_id;
    return jsonb_build_object('changed', v_new <> v_now);
  end if;
  update relay.line_identities i set line_name = v_new where i.user_id = p_user_id and v_new <> v_now;
  return jsonb_build_object('changed', false);
end;
$function$;
revoke all on function public.asn_relay_line_name_follow(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_name_follow(uuid, text) to service_role;

commit;
