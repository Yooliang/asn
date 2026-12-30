begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION relay.window_rename_members(p_node text, p_from text, p_to text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old text;
  v_new text;
  r record;
  v_moved int := 0;
  v_conflicts int := 0;
begin
  if p_from is null or p_to is null
     or char_length(btrim(p_from)) not between 1 and 60 or char_length(btrim(p_to)) not between 1 and 60
     or position('~' in p_from) > 0 or position('~' in p_to) > 0 or p_from = p_to then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_old := p_node || '~' || p_from;
  v_new := p_node || '~' || p_to;
  for r in select m.room_id, m.left_at from relay.room_members m where m.member = v_old order by m.room_id for update loop
    if r.left_at is null then
      delete from relay.room_members x where x.room_id = r.room_id and x.member = v_new and x.left_at is not null;
    end if;
    if exists (select 1 from relay.room_members x where x.room_id = r.room_id and x.member = v_new) then
      v_conflicts := v_conflicts + 1;
      continue;
    end if;
    perform relay.room_member_key_move(r.room_id, v_old, v_new);
    v_moved := v_moved + 1;
  end loop;
  return jsonb_build_object('ok', true, 'moved', v_moved, 'conflicts', v_conflicts);
end;
$function$;
revoke all on function relay.window_rename_members(text, text, text) from public, anon, authenticated;

create or replace function public.asn_relay_group_invite_revoke(p_user uuid, p_node text, p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_used timestamptz;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  select used_at into v_used from relay.person_invites where id = p_id and created_by_user = p_user for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if v_used is not null then return jsonb_build_object('error', 'invite_used'); end if;
  update relay.person_invites set revoked_at = now() where id = p_id and revoked_at is null;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_group_invite_revoke(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_revoke(uuid, text, uuid) to service_role;

commit;
