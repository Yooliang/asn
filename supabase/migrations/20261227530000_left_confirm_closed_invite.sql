begin;

set local lock_timeout = '5s';

create or replace function relay.room_member_here(p_room text, p_member text)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from relay.room_members m where m.room_id = p_room and m.member = p_member and m.left_at is null);
$function$;
revoke all on function relay.room_member_here(text, text) from public, anon, authenticated;

create or replace function relay.invite_shut(p_kind text, p_room text)
 returns text language sql stable security definer set search_path to ''
as $function$
  select case
    when p_kind <> 'room' then null
    when not exists (select 1 from relay.rooms r where r.id = p_room and r.archived_at is null) then 'room_closed'
    when (select c.total >= c.cap or c.humans >= 10 from relay.group_counts(p_room) c) then 'member_limit'
  end;
$function$;
revoke all on function relay.invite_shut(text, text) from public, anon, authenticated;

create or replace function public.asn_relay_group_confirm_list(p_user uuid, p_node text, p_room text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_rt uuid;
  v_key text;
  v_from bigint;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_key := relay.room_human_member(p_room, p_user);
  if v_key is null then return jsonb_build_object('error', 'not_member'); end if;
  select m.visible_from_seq into v_from from relay.room_members m where m.room_id = p_room and m.member = v_key;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  return jsonb_build_object('confirms', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'short', substr(c.id::text, 1, 8), 'kind', c.kind, 'kind_label', relay.confirm_kind_label(c.kind), 'summary', c.summary,
      'status', case when c.status = 'pending' and c.expires_at <= now() then 'expired' else c.status end,
      'requester_name', relay.room_display_name(p_room, c.requester),
      'requester_owner', relay.room_owner_name(c.requester, v_rt),
      'is_host', c.host_user = p_user,
      'created_at', c.created_at, 'decided_at', c.decided_at, 'signed', c.signed) order by c.created_at desc), '[]'::jsonb)
    from (select * from relay.room_confirms x where x.room_id = p_room and x.request_seq > coalesce(v_from, 0)
            and (x.status <> 'pending' or relay.room_member_here(p_room, x.requester)) order by x.created_at desc limit 50) c));
end;
$function$;
revoke all on function public.asn_relay_group_confirm_list(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_list(uuid, text, text) to service_role;

create or replace function public.asn_relay_group_confirm_decide(p_user uuid, p_node text, p_room text, p_id uuid, p_approve boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  c relay.room_confirms%rowtype;
  v_hk text;
  v_seq bigint;
  v_short text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  select * into c from relay.room_confirms where id = p_id and room_id = p_room for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if c.host_user <> p_user then return jsonb_build_object('error', 'forbidden'); end if;
  if c.status <> 'pending' then return jsonb_build_object('error', 'already_decided'); end if;
  if c.expires_at <= now() then return jsonb_build_object('error', 'expired'); end if;
  if p_approve and not relay.room_member_here(p_room, c.requester) then return jsonb_build_object('error', 'ai_left'); end if;
  v_short := substr(c.id::text, 1, 8);
  update relay.room_confirms set status = case when p_approve then 'approved' else 'denied' end,
    decided_at = now(), decided_by_user = p_user, signed = true where id = c.id;
  v_seq := relay.room_append(p_room, v_hk, 'owner',
    case when p_approve then '【主持人已確認 #' || v_short || '】可以執行：' || c.summary
         else '【主持人已拒絕 #' || v_short || '】不要執行：' || c.summary end,
    array[c.requester], 'human', false, p_user);
  update relay.room_confirms set decision_seq = v_seq where id = c.id;
  return jsonb_build_object('id', c.id, 'status', case when p_approve then 'approved' else 'denied' end, 'seq', v_seq,
                            'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;
revoke all on function public.asn_relay_group_confirm_decide(uuid, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_decide(uuid, text, text, uuid, boolean) to service_role;

create or replace function public.asn_relay_group_confirm_status(p_node text, p_agent text, p_id uuid, p_consume boolean DEFAULT true)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text := relay.room_caller_key(p_node, p_agent, false);
  c relay.room_confirms%rowtype;
begin
  if v_key is null then return jsonb_build_object('error', 'forbidden'); end if;
  select * into c from relay.room_confirms where id = p_id and requester = v_key for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if not relay.room_member_here(c.room_id, v_key) then return jsonb_build_object('status', 'left'); end if;
  if c.status = 'denied' then return jsonb_build_object('status', 'denied'); end if;
  if c.consumed_at is not null then return jsonb_build_object('status', 'used'); end if;
  if c.expires_at <= now() then return jsonb_build_object('status', 'expired'); end if;
  if c.status = 'pending' then return jsonb_build_object('status', 'pending'); end if;
  if coalesce(p_consume, true) then
    update relay.room_confirms set consumed_at = now() where id = c.id;
    return jsonb_build_object('status', 'approved', 'consumed', true);
  end if;
  return jsonb_build_object('status', 'approved', 'consumed', false);
end;
$function$;
revoke all on function public.asn_relay_group_confirm_status(text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_status(text, text, uuid, boolean) to service_role;

create or replace function public.asn_relay_group_invite_preview(p_user uuid, p_node text, p_code_hash text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  i relay.person_invites%rowtype;
  v_inviter text;
  v_shut text;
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
  v_shut := relay.invite_shut(i.kind, i.room_id);
  if v_shut is not null then return jsonb_build_object('error', v_shut); end if;
  v_inviter := (select t.owner_name from relay.tenants t where t.owner_user = i.created_by_user);
  return jsonb_build_object('kind', i.kind, 'inviter_name', v_inviter, 'expires_at', i.expires_at,
    'room_name', case when i.kind = 'room' then (select r.name from relay.rooms r where r.id = i.room_id) end,
    'seed_count', case when i.kind = 'conversation' then i.seed_count end);
end;
$function$;
revoke all on function public.asn_relay_group_invite_preview(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_preview(uuid, text, text) to service_role;

create or replace function public.asn_relay_group_invite_peek(p_code_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  i relay.person_invites%rowtype;
  v_shut text;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into i from relay.person_invites where code_hash = p_code_hash;
  if not found or i.revoked_at is not null or i.used_at is not null or i.expires_at <= now() then
    return jsonb_build_object('valid', false);
  end if;
  v_shut := relay.invite_shut(i.kind, i.room_id);
  if v_shut is not null then return jsonb_build_object('valid', false, 'reason', v_shut); end if;
  return jsonb_build_object('valid', true,
    'inviter_name', (select t.owner_name from relay.tenants t where t.owner_user = i.created_by_user),
    'room_name', case when i.kind = 'room' then (select r.name from relay.rooms r where r.id = i.room_id) end);
end;
$function$;
revoke all on function public.asn_relay_group_invite_peek(text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_peek(text) to service_role;

create or replace function public.asn_relay_group_invite_accept(p_user uuid, p_node text, p_code_hash text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  i relay.person_invites%rowtype;
  v_room text;
  v_name text;
  v_last bigint;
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
  if i.used_at is not null and i.used_by_user = p_user and i.result_room is not null
     and relay.room_human_member(i.result_room, p_user) is not null then
    return jsonb_build_object('joined', true, 'room_id', i.result_room, 'kind', i.kind, 'name', (select r.name from relay.rooms r where r.id = i.result_room));
  end if;
  if i.revoked_at is not null then return jsonb_build_object('error', 'invite_revoked'); end if;
  if i.used_at is not null then return jsonb_build_object('error', 'invite_used'); end if;
  if i.expires_at <= now() then return jsonb_build_object('error', 'invite_expired'); end if;
  if i.created_by_user = p_user then return jsonb_build_object('error', 'own_invite'); end if;
  if relay.group_limit_hit(p_user, false) then return jsonb_build_object('error', 'room_limit'); end if;

  if i.kind = 'room' then
    select last_seq into v_last from relay.rooms where id = i.room_id and archived_at is null for update;
    if not found then
      return jsonb_build_object('error', 'room_closed');
    end if;
    if relay.room_human_member(i.room_id, p_user) is not null then return jsonb_build_object('error', 'already_member'); end if;
    if relay.invite_shut(i.kind, i.room_id) is not null then return jsonb_build_object('error', 'member_limit'); end if;
    perform relay.group_add_human(i.room_id, p_user, 'member', 'invite', v_last);
    v_room := i.room_id;
  else
    if relay.group_limit_hit(i.created_by_user, true) then return jsonb_build_object('error', 'inviter_room_limit'); end if;
    if i.source_partner_id is not null then
      select p.node, p.current_name into i.source_node, i.source_agent from relay.partners p
        where p.partner_id = coalesce((select h.partner_id from relay.partner_handovers h where h.replaced_id = i.source_partner_id order by h.at desc, h.partner_id limit 1), i.source_partner_id)
          and p.current_name is not null
          and p.tenant_id is not distinct from relay.user_tenant(i.created_by_user);
      if not found then return jsonb_build_object('error', 'not_found'); end if;
    end if;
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
  if i.ask_cards is not null or i.exec_cards is not null then
    insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
    select distinct on (a.pid) a.pid, p_user, a.node, coalesce(i.ask_cards, 0), coalesce(i.exec_cards, 0)
      from (select coalesce(m.partner_id, relay.room_member_partner(m.member)) pid, split_part(m.member, '~', 1) node
              from relay.room_members m
             where m.room_id = v_room and m.left_at is null and position('~' in m.member) > 1) a
     where a.pid is not null and relay.ai_owner(a.node) = i.created_by_user
       and exists (select 1 from relay.partners p where p.partner_id = a.pid)
     order by a.pid
    on conflict (ai_partner, user_id) do update
      set ask_cards = relay.ai_cards.ask_cards + excluded.ask_cards,
          exec_cards = relay.ai_cards.exec_cards + excluded.exec_cards,
          updated_at = now();
  end if;
  perform relay.group_system_msg(v_room, '~u:' || p_user::text, relay.room_display_name(v_room, '~u:' || p_user::text) || ' 加入了群組。');
  update relay.person_invites set used_at = now(), used_by_user = p_user, result_room = v_room where id = i.id;
  select name into v_name from relay.rooms where id = v_room;
  return jsonb_build_object('room_id', v_room, 'name', v_name, 'kind', i.kind, 'bell_topics', to_jsonb(relay.room_bells(v_room)));
end;
$function$;
revoke all on function public.asn_relay_group_invite_accept(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_invite_accept(uuid, text, text) to service_role;

commit;
