begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_group_invite_preview(p_user uuid, p_node text, p_code_hash text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  i relay.person_invites%rowtype;
  v_inviter text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if (select count(*) from relay.invite_attempts a where a.user_id = p_user and a.at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into i from relay.person_invites where code_hash = p_code_hash;
  if not found then
    insert into relay.invite_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  if i.used_at is not null and i.used_by_user = p_user and i.result_room is not null
     and relay.room_human_member(i.result_room, p_user) is not null then
    return jsonb_build_object('joined', true, 'room_id', i.result_room, 'kind', i.kind, 'room_name', (select r.name from relay.rooms r where r.id = i.result_room));
  end if;
  if i.kind = 'room' and i.created_by_user <> p_user and relay.room_human_member(i.room_id, p_user) is not null then
    return jsonb_build_object('joined', true, 'room_id', i.room_id, 'kind', i.kind, 'room_name', (select r.name from relay.rooms r where r.id = i.room_id));
  end if;
  if i.revoked_at is not null then return jsonb_build_object('error', 'invite_revoked'); end if;
  if i.used_at is not null then return jsonb_build_object('error', 'invite_used'); end if;
  if i.expires_at <= now() then return jsonb_build_object('error', 'invite_expired'); end if;
  v_inviter := (select t.owner_name from relay.tenants t where t.owner_user = i.created_by_user);
  return jsonb_build_object('kind', i.kind, 'inviter_name', v_inviter, 'expires_at', i.expires_at,
    'room_name', case when i.kind = 'room' then (select r.name from relay.rooms r where r.id = i.room_id) end,
    'seed_count', case when i.kind = 'conversation' then i.seed_count end);
end;
$function$;

commit;
