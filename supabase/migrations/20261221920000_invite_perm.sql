begin;

alter table relay.person_invites
  add column if not exists invitee text not null default 'asn',
  add column if not exists perm text,
  add column if not exists ai_note text,
  add column if not exists consent_at timestamptz,
  add column if not exists consent_by uuid,
  add column if not exists consent_version text;
alter table relay.person_invites add constraint person_invites_invitee_check check (invitee in ('asn', 'line'));
alter table relay.person_invites add constraint person_invites_perm_check check (perm is null or perm in ('view', 'ask', 'do'));
alter table relay.person_invites add constraint person_invites_ai_note_check
  check (ai_note is null or (char_length(ai_note) between 1 and 50 and ai_note !~ '[[:cntrl:]]'));
alter table relay.person_invites add constraint person_invites_consent_check
  check (perm is null or perm = 'view' or (consent_at is not null and consent_by is not null and consent_version is not null));

alter table relay.room_members
  add column if not exists invited_by uuid,
  add column if not exists perm text,
  add column if not exists ai_note text,
  add column if not exists consent_at timestamptz,
  add column if not exists consent_by uuid,
  add column if not exists consent_version text;
alter table relay.room_members add constraint room_members_perm_check check (perm is null or perm in ('view', 'ask', 'do'));
alter table relay.room_members add constraint room_members_ai_note_check
  check (ai_note is null or (char_length(ai_note) between 1 and 50 and ai_note !~ '[[:cntrl:]]'));
alter table relay.room_members add constraint room_members_consent_check
  check (perm is null or perm = 'view' or (consent_at is not null and consent_by is not null and consent_version is not null));

drop function if exists public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text);
create or replace function public.asn_relay_group_invite_create(p_user uuid, p_node text, p_kind text, p_room text, p_src_node text, p_src_agent text, p_seed integer, p_code_hash text,
  p_invitee text default null, p_perm text default null, p_ai_note text default null, p_consent_version text default null)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_t uuid;
  v_id uuid;
  v_exp timestamptz;
  v_seed integer := least(greatest(coalesce(p_seed, 40), 0), 50);
  v_hk text;
  v_invitee text := coalesce(p_invitee, 'asn');
  v_consent_at timestamptz := case when p_consent_version is not null then now() end;
  v_consent_by uuid := case when p_consent_version is not null then p_user end;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_t := relay.user_tenant(p_user);
  if v_t is null or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' or p_kind not in ('conversation', 'room') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_invitee not in ('asn', 'line')
     or (p_perm is not null and p_perm not in ('view', 'ask', 'do'))
     or (p_ai_note is not null and (char_length(p_ai_note) not between 1 and 50 or p_ai_note ~ '[[:cntrl:]]'))
     or (p_consent_version is not null and p_consent_version !~ '^[A-Za-z0-9._-]{1,32}$') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_perm is not null and p_perm <> 'view' and p_consent_version is null then
    return jsonb_build_object('error', 'consent_required');
  end if;
  if (select count(*) from relay.person_invites i where i.created_by_user = p_user and i.created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if p_kind = 'room' then
    v_hk := relay.room_human_member(p_room, p_user);
    if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
    if relay.room_host(p_room) is distinct from p_user
       and not exists (select 1 from relay.room_members m where m.room_id = p_room and m.member = v_hk and m.role in ('owner', 'admin')) then
      return jsonb_build_object('error', 'forbidden');
    end if;
    insert into relay.person_invites (code_hash, kind, room_id, created_by_user, invitee, perm, ai_note, consent_at, consent_by, consent_version)
      values (p_code_hash, 'room', p_room, p_user, v_invitee, p_perm, p_ai_note, v_consent_at, v_consent_by, p_consent_version)
      returning id, expires_at into v_id, v_exp;
    return jsonb_build_object('id', v_id, 'kind', 'room', 'expires_at', v_exp, 'uses', 1);
  end if;
  if p_src_node is null
     or not exists (select 1 from relay.nodes n where n.id = p_src_node and n.tenant_id = v_t and n.status = 'active')
     or (coalesce(p_src_agent, '') <> '' and not exists (select 1 from relay.roster r where r.node = p_src_node and r.name = p_src_agent)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into relay.person_invites (code_hash, kind, source_node, source_agent, seed_count, created_by_user, invitee, perm, ai_note, consent_at, consent_by, consent_version)
    values (p_code_hash, 'conversation', p_src_node, nullif(p_src_agent, ''), v_seed, p_user, v_invitee, p_perm, p_ai_note, v_consent_at, v_consent_by, p_consent_version)
    returning id, expires_at into v_id, v_exp;
  return jsonb_build_object('id', v_id, 'kind', 'conversation', 'expires_at', v_exp, 'seed_count', v_seed, 'uses', 1);
end;
$function$;

create or replace function public.asn_relay_group_note_list(p_user uuid, p_node text, p_room text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
begin
  if not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if relay.room_human_member(p_room, p_user) is null then
    return jsonb_build_object('error', 'not_member');
  end if;
  return jsonb_build_object('notes', coalesce((
    select jsonb_agg(jsonb_build_object('member', m.member, 'name', m.display_name, 'perm', m.perm, 'ai_note', m.ai_note) order by m.joined_at, m.member)
      from relay.room_members m
     where m.room_id = p_room and m.invited_by = p_user and m.left_at is null), '[]'::jsonb));
end;
$function$;

create or replace function public.asn_relay_group_invite_accept(p_user uuid, p_node text, p_code_hash text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  i relay.person_invites%rowtype;
  v_room text;
  v_name text;
  v_last bigint;
  c record;
  v_res jsonb;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if relay.user_tenant(p_user) is null then return jsonb_build_object('error', 'no_account'); end if;
  if (select count(*) from relay.invite_attempts a where a.user_id = p_user and a.at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into i from relay.person_invites where code_hash = p_code_hash for update;
  if not found then
    insert into relay.invite_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  if i.revoked_at is not null then return jsonb_build_object('error', 'invite_revoked'); end if;
  if i.used_at is not null then return jsonb_build_object('error', 'invite_used'); end if;
  if i.expires_at <= now() then return jsonb_build_object('error', 'invite_expired'); end if;
  if i.created_by_user = p_user then return jsonb_build_object('error', 'own_invite'); end if;
  if relay.group_limit_hit(p_user, false) then return jsonb_build_object('error', 'room_limit'); end if;

  if i.kind = 'room' then
    select last_seq into v_last from relay.rooms where id = i.room_id and archived_at is null for update;
    if not found then
      return jsonb_build_object('error', 'invalid_invite');
    end if;
    if relay.room_human_member(i.room_id, p_user) is not null then return jsonb_build_object('error', 'already_member'); end if;
    select * into c from relay.group_counts(i.room_id);
    if c.total >= c.cap or c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
    perform relay.group_add_human(i.room_id, p_user, 'member', 'invite', v_last);
    v_room := i.room_id;
  else
    if relay.group_limit_hit(i.created_by_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
    v_res := relay.group_build_upgrade(i.created_by_user, i.source_node, i.source_agent, i.seed_count, null, null);
    v_room := v_res->>'id';
    perform relay.group_add_human(v_room, p_user, 'member', 'invite', 0);
    select last_seq into v_last from relay.rooms where id = v_room;
    update relay.room_members set read_seq = v_last where room_id = v_room and member = '~u:' || p_user::text;
  end if;
  update relay.room_members
     set invited_by = i.created_by_user, perm = i.perm, ai_note = i.ai_note,
         consent_at = i.consent_at, consent_by = i.consent_by, consent_version = i.consent_version
   where room_id = v_room and member = '~u:' || p_user::text;
  perform relay.group_system_msg(v_room, '~u:' || p_user::text, relay.room_display_name(v_room, '~u:' || p_user::text) || ' 加入了群組。');
  update relay.person_invites set used_at = now(), used_by_user = p_user, result_room = v_room where id = i.id;
  select name into v_name from relay.rooms where id = v_room;
  return jsonb_build_object('room_id', v_room, 'name', v_name, 'kind', i.kind, 'bell_topics', to_jsonb(relay.room_bells(v_room)));
end;
$function$;


revoke all on function public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text, text, text, text, text) to service_role;
revoke all on function public.asn_relay_group_note_list(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_note_list(uuid, text, text) to service_role;

commit;
