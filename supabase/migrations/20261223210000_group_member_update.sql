begin;

create or replace function public.asn_relay_group_member_update(p_user uuid, p_node text, p_room text, p_ref uuid,
  p_perm text, p_note_set boolean, p_ai_note text, p_consent_version text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  m relay.room_members%rowtype;
  v_old int;
  v_new int;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_ref is null or (p_perm is null and not coalesce(p_note_set, false))
     or (p_perm is not null and p_perm not in ('view', 'ask', 'do'))
     or (p_ai_note is not null and (not coalesce(p_note_set, false) or char_length(p_ai_note) not between 1 and 50 or p_ai_note ~ '[[:cntrl:]]'))
     or (p_consent_version is not null and p_consent_version !~ '^[A-Za-z0-9._-]{1,32}$') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  select * into m from relay.room_members x where x.room_id = p_room and x.member_ref = p_ref and x.left_at is null for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if m.member !~ '^~u:[0-9a-f-]{36}$' or m.member = v_hk then return jsonb_build_object('error', 'bad_request'); end if;
  if p_perm is not null and relay.room_host(p_room) is distinct from p_user then return jsonb_build_object('error', 'not_host_perm'); end if;
  if coalesce(p_note_set, false) and m.invited_by is distinct from p_user then return jsonb_build_object('error', 'not_inviter'); end if;
  if p_perm is not null then
    v_old := coalesce(array_position(array['view', 'ask', 'do'], m.perm), 3);
    v_new := array_position(array['view', 'ask', 'do'], p_perm);
    if p_perm <> 'view' and (v_new > v_old or m.consent_at is null) then
      if p_consent_version is null then return jsonb_build_object('error', 'consent_required'); end if;
      update relay.room_members set perm = p_perm, consent_at = now(), consent_by = p_user, consent_version = p_consent_version
        where room_id = p_room and member = m.member;
    else
      update relay.room_members set perm = p_perm where room_id = p_room and member = m.member;
    end if;
  end if;
  if coalesce(p_note_set, false) then
    update relay.room_members set ai_note = p_ai_note where room_id = p_room and member = m.member;
  end if;
  select * into m from relay.room_members x where x.room_id = p_room and x.member = m.member;
  return jsonb_build_object('ok', true, 'perm', m.perm, 'ai_note', m.ai_note);
end;
$function$;

revoke all on function public.asn_relay_group_member_update(uuid, text, text, uuid, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_member_update(uuid, text, text, uuid, text, boolean, text, text) to service_role;

commit;
