begin;

set local lock_timeout = '5s';

alter table relay.person_invites add column if not exists source_partner_id text;

create or replace function relay.group_build_upgrade(p_user uuid, p_src_node text, p_src_agent text, p_seed integer, p_name text, p_extra text[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_who text := coalesce(p_src_agent, '');
  v_pid text := relay.partner_resolve(p_src_node, nullif(v_who, ''), true);
  v_t uuid := relay.user_tenant(p_user);
  v_alias text := public.asn_person_alias(p_user);
  v_src text := case when v_who = '' then p_src_node else p_src_node || '~' || v_who end;
  v_id text := relay.group_new_id();
  v_oname text := (select t.owner_name from relay.tenants t where t.id = relay.user_tenant(p_user));
  v_name text;
  v_n integer := least(greatest(coalesce(p_seed, 40), 0), 50);
  v_copied integer := 0;
  v_last bigint;
  k text;
  r record;
begin
  v_name := left(coalesce(nullif(btrim(p_name), ''),
    v_oname || ' 與 ' || case when v_who = '' then p_src_node else v_who end || ' 的群組'), 60);
  insert into relay.rooms (id, name, created_by, tenant_id, created_by_user, origin)
    values (v_id, v_name, '~u:' || p_user::text, v_t, p_user,
            jsonb_build_object('node', p_src_node, 'agent', nullif(v_who, '')));
  insert into relay.room_pins (room_id) values (v_id);
  perform relay.group_add_human(v_id, p_user, 'owner', 'upgrade', 0);
  perform relay.group_add_ai(v_id, v_src, p_user, 'upgrade', 0);
  foreach k in array coalesce(p_extra, array[]::text[]) loop
    if k <> v_src then perform relay.group_add_ai(v_id, k, p_user, 'upgrade', 0); end if;
  end loop;
  if v_n > 0 then
    for r in
      select * from (
        select (array_agg(m.body order by m.created_at, m.id))[1] as body,
               case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
               min(m.created_at) as at
        from relay.messages m
        where m.tenant_id = v_t and m.person_user = p_user
          and ((m.from_agent = v_alias and case when v_pid is not null and m.to_partner_id is not null then m.to_partner_id = v_pid
                                                else m.to_node = p_src_node and coalesce(m.to_agent, '') = v_who end)
            or (m.from_agent is distinct from v_alias and case when v_pid is not null and m.from_partner_id is not null then m.from_partner_id = v_pid
                                                               else m.from_node = p_src_node and coalesce(m.from_agent, '') = v_who end))
        group by coalesce(m.fanout_id, m.id)
        order by min(m.created_at) desc limit v_n
      ) g order by g.at
    loop
      perform relay.room_append(v_id, case when r.dir = 'me' then '~u:' || p_user::text else v_src end,
                                case when r.dir = 'me' then 'owner' else 'member' end, left(r.body, 20000), '{}'::text[],
                                case when r.dir = 'me' then 'human' else 'ai' end, true,
                                case when r.dir = 'me' then p_user end, r.at);
      v_copied := v_copied + 1;
    end loop;
  end if;
  select last_seq into v_last from relay.rooms where id = v_id;
  update relay.room_members set read_seq = v_last where room_id = v_id;
  if v_copied > 0 then
    perform relay.group_system_msg(v_id, '~u:' || p_user::text, '這個群組由一對一對話升級而來，前面 ' || v_copied || ' 則是複製的開頭紀錄。');
  end if;
  return jsonb_build_object('id', v_id, 'name', v_name, 'copied', v_copied);
end;
$function$;

create or replace function public.asn_relay_group_invite_create(p_user uuid, p_node text, p_kind text, p_room text, p_src_node text, p_src_agent text, p_seed integer, p_code_hash text,
  p_invitee text default null, p_perm text default null, p_ai_note text default null, p_consent_version text default null,
  p_ask_cards integer default null, p_exec_cards integer default null)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_t uuid;
  v_id uuid;
  v_exp timestamptz;
  v_seed integer := least(greatest(coalesce(p_seed, 40), 0), 50);
  v_hk text;
  v_who text := nullif(p_src_agent, '');
  v_invitee text := coalesce(p_invitee, 'asn');
  v_consent_at timestamptz := case when p_consent_version is not null then now() end;
  v_consent_by uuid := case when p_consent_version is not null then p_user end;
  v_c record;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_t := relay.user_tenant(p_user);
  if v_t is null or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' or p_kind not in ('conversation', 'room') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_invitee not in ('asn', 'line')
     or (p_perm is not null and p_perm not in ('view', 'ask', 'do'))
     or (p_ai_note is not null and (char_length(p_ai_note) not between 1 and 50 or p_ai_note ~ '[[:cntrl:]]'))
     or (p_consent_version is not null and p_consent_version !~ '^[A-Za-z0-9._-]{1,32}$')
     or p_ask_cards < 0 or p_exec_cards < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_perm is not null and p_perm <> 'view' and p_consent_version is null then
    return jsonb_build_object('error', 'consent_required');
  end if;
  if (select count(*) from relay.person_invites i where i.created_by_user = p_user and i.created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'invite_too_many');
  end if;
  if p_kind = 'room' then
    v_hk := relay.room_human_member(p_room, p_user);
    if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
    if relay.room_host(p_room) is distinct from p_user
       and not exists (select 1 from relay.room_members m where m.room_id = p_room and m.member = v_hk and m.role in ('owner', 'admin')) then
      return jsonb_build_object('error', 'forbidden');
    end if;
    select * into v_c from relay.group_counts(p_room);
    if v_c.total >= v_c.cap or v_c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
    insert into relay.person_invites (code_hash, kind, room_id, created_by_user, invitee, perm, ai_note, consent_at, consent_by, consent_version, ask_cards, exec_cards)
      values (p_code_hash, 'room', p_room, p_user, v_invitee, p_perm, p_ai_note, v_consent_at, v_consent_by, p_consent_version,
        p_ask_cards, p_exec_cards)
      returning id, expires_at into v_id, v_exp;
    return jsonb_build_object('id', v_id, 'kind', 'room', 'expires_at', v_exp, 'uses', 1);
  end if;
  if p_src_node is null
     or not exists (select 1 from relay.nodes n where n.id = p_src_node and n.tenant_id = v_t and n.status = 'active')
     or (v_who is not null and not exists (select 1 from relay.roster r where r.node = p_src_node and r.name = v_who)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if relay.group_limit_hit(p_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
  insert into relay.person_invites (code_hash, kind, source_node, source_agent, source_partner_id, seed_count, created_by_user, invitee, perm, ai_note, consent_at, consent_by, consent_version, ask_cards, exec_cards)
    values (p_code_hash, 'conversation', p_src_node, v_who, relay.partner_resolve(p_src_node, v_who, true), v_seed, p_user, v_invitee, p_perm, p_ai_note, v_consent_at, v_consent_by, p_consent_version,
      p_ask_cards, p_exec_cards)
    returning id, expires_at into v_id, v_exp;
  return jsonb_build_object('id', v_id, 'kind', 'conversation', 'expires_at', v_exp, 'seed_count', v_seed, 'uses', 1);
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
      return jsonb_build_object('error', 'invalid_invite');
    end if;
    if relay.room_human_member(i.room_id, p_user) is not null then return jsonb_build_object('error', 'already_member'); end if;
    select * into c from relay.group_counts(i.room_id);
    if c.total >= c.cap or c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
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

commit;
