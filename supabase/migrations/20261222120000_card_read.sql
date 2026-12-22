begin;

create or replace function relay.room_card_ais(p_room text, p_member text)
 returns setof text language sql stable security definer set search_path to ''
as $function$
  select a.member from relay.room_members m
    join relay.room_members a on a.room_id = m.room_id and a.left_at is null and position('~' in a.member) > 1
   where m.room_id = p_room and m.member = p_member and m.member like '~u:%'
     and public.asn_user_owns_node(m.invited_by, split_part(a.member, '~', 1))
     and coalesce(a.partner_id, relay.room_member_partner(a.member)) is not null
   order by a.joined_at, a.member;
$function$;
revoke all on function relay.room_card_ais(text, text) from public, anon, authenticated;

create or replace function relay.room_card_left(p_room text, p_member text, p_ai text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
           'ask', case when m.ask_cards is not null then coalesce(c.ask_cards, m.ask_cards) end,
           'exec', case when m.exec_cards is not null then coalesce(c.exec_cards, m.exec_cards) end)
    from relay.room_members m
    join relay.room_members a on a.room_id = m.room_id and a.member = p_ai
    left join relay.room_cards c on c.room_id = m.room_id and c.member = m.member
         and c.ai_node = split_part(a.member, '~', 1) and c.ai_partner = coalesce(a.partner_id, relay.room_member_partner(a.member))
   where m.room_id = p_room and m.member = p_member and (m.ask_cards is not null or m.exec_cards is not null);
$function$;
revoke all on function relay.room_card_left(text, text, text) from public, anon, authenticated;

create or replace function public.asn_relay_group_read(p_node text, p_agent text, p_room text, p_since bigint, p_limit integer, p_owner boolean, p_tail boolean, p_mark boolean, p_signed_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
  v_read bigint;
  v_vis bigint;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_since bigint;
  v_msgs jsonb;
  v_max bigint;
  v_last bigint;
  v_rt uuid;
  v_reader uuid;
  v_mem jsonb;
  v_reads jsonb;
  v_wakes jsonb;
  v_ai boolean;
begin
  if v_key is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not relay.room_can(p_room, p_node, v_key) then
    return jsonb_build_object('error', 'not_member');
  end if;
  select r.tenant_id, r.last_seq into v_rt, v_last from relay.rooms r where r.id = p_room;
  v_reader := relay.member_tenant(v_key, v_rt);
  select read_seq, visible_from_seq into v_read, v_vis from relay.room_members where room_id = p_room and member = v_key;
  v_mem := relay.receipt_members(p_room, v_reader, v_rt);
  v_ai := not coalesce(p_owner, false) and v_key <> '~owner' and v_key not like '~u:%';
  v_since := coalesce(p_since, case when p_tail then null else v_read end);
  select coalesce(jsonb_agg(jsonb_build_object(
      'seq', s.seq,
      'from', relay.room_ext_key(p_room, s.from_member, v_reader, v_rt),
      'from_name', relay.room_display_name(p_room, s.from_member),
      'trust', case when s.trust = 'owner' and relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader then 'owner' else 'member' end,
      'from_kind', relay.msg_kind(s.from_kind, s.from_member, s.trust),
      'relation', case
        when s.from_kind = 'system' then 'system'
        when relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader
          then case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'human' then 'mine' else 'mine_ai' end
        else 'other' end,
      'from_owner_name', case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai' then relay.room_owner_name(s.from_member, v_rt) end,
      'from_label', case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai'
        then relay.room_display_name(p_room, s.from_member) || '（' || coalesce(relay.room_owner_name(s.from_member, v_rt), '?') || '）'
        else relay.room_display_name(p_room, s.from_member) end,
      'from_display_label', relay.room_display_label(p_room, s.from_member, v_reader, v_rt, relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai'),
      'body', s.body,
      'mentions', (select coalesce(jsonb_agg(relay.room_ext_key(p_room, mk.k, v_reader, v_rt) order by mk.i), '[]'::jsonb)
                   from unnest(s.mentions) with ordinality as mk(k, i)),
      'at', s.at,
      'is_seed', s.is_seed,
      'wake_ok', not (v_key = any(s.suppressed)),
      'reply_to', relay.room_quote(p_room, s.reply_to_seq, v_vis, v_reader, v_rt),
      'wake_info', relay.wake_view(p_room, s.wake_info, v_reader, v_rt)
    ) || case when s.from_kind is distinct from 'system' and not s.is_seed
              then relay.receipt_of(v_mem, s.seq, s.from_member, relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader)
              else '{}'::jsonb end
         || case when v_ai and s.from_kind is distinct from 'system' then relay.room_reader_perm(p_room, s.from_member, s.from_perm, p_node) else '{}'::jsonb end
         || case when v_ai and s.from_member like '~u:%' and v_key in (select relay.room_card_ais(p_room, s.from_member))
              then coalesce((select jsonb_build_object('from_ask_cards', l->'ask', 'from_exec_cards', l->'exec')
                               from relay.room_card_left(p_room, s.from_member, v_key) l where l is not null), '{}'::jsonb)
              else '{}'::jsonb end
      order by s.seq), '[]'::jsonb), max(s.seq)
  into v_msgs, v_max
  from (
    select * from (
      select m.* from relay.room_messages m
      where m.room_id = p_room and m.seq > coalesce(v_vis, 0) and (v_since is null or m.seq > v_since)
      order by case when v_since is null then -m.seq else m.seq end
      limit v_limit
    ) t
  ) s;
  if v_max is not null and coalesce(p_mark, p_since is null and not coalesce(p_tail, false)) then
    update relay.room_members set read_seq = greatest(read_seq, v_max) where room_id = p_room and member = v_key;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('seq', m.seq) || relay.receipt_of(v_mem, m.seq, m.from_member, true) order by m.seq), '[]'::jsonb)
    into v_reads
  from relay.room_messages m
  where m.room_id = p_room and m.seq > greatest(coalesce(v_vis, 0), coalesce(v_last, 0) - 40)
    and not m.is_seed and m.from_kind is distinct from 'system'
    and relay.member_tenant(m.from_member, v_rt) is not distinct from v_reader;
  select coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'wake_info', relay.wake_view(p_room, m.wake_info, v_reader, v_rt)) order by m.seq), '[]'::jsonb)
    into v_wakes
  from relay.room_messages m
  where m.room_id = p_room and m.seq > greatest(coalesce(v_vis, 0), coalesce(v_last, 0) - 40)
    and not m.is_seed and m.from_kind is distinct from 'system'
    and m.wake_info is not null and jsonb_typeof(m.wake_info) = 'array';
  return jsonb_build_object('messages', v_msgs, 'last_seq', v_last, 'key', v_key, 'reads', v_reads, 'wakes', v_wakes)
    || case when v_ai then jsonb_build_object('room_perm', relay.node_cap_fresh(p_node, 'room_perm')) else '{}'::jsonb end
    || case when v_key like '~u:%' and exists (select 1 from relay.room_members m
                where m.room_id = p_room and m.member = v_key and (m.ask_cards is not null or m.exec_cards is not null))
       then jsonb_build_object('my_cards', coalesce((
              select jsonb_agg(jsonb_build_object('ai', relay.room_ext_key(p_room, a.x, v_reader, v_rt), 'name', relay.room_display_name(p_room, a.x))
                               || relay.room_card_left(p_room, v_key, a.x) order by a.n)
                from relay.room_card_ais(p_room, v_key) with ordinality as a(x, n)), '[]'::jsonb))
       else '{}'::jsonb end;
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
    select jsonb_agg(jsonb_build_object('member', m.member, 'name', m.display_name, 'perm', m.perm, 'ai_note', m.ai_note, 'ask_cards', m.ask_cards, 'exec_cards', m.exec_cards,
             'cards', case when m.ask_cards is not null or m.exec_cards is not null then coalesce((
               select jsonb_agg(jsonb_build_object('ai', a.x, 'name', relay.room_display_name(p_room, a.x),
                                  'partner_id', (select coalesce(ai.partner_id, relay.room_member_partner(ai.member)) from relay.room_members ai where ai.room_id = p_room and ai.member = a.x))
                                || relay.room_card_left(p_room, m.member, a.x) order by a.n)
                 from relay.room_card_ais(p_room, m.member) with ordinality as a(x, n)), '[]'::jsonb) end) order by m.joined_at, m.member)
      from relay.room_members m
     where m.room_id = p_room and m.invited_by = p_user and m.left_at is null), '[]'::jsonb));
end;
$function$;

commit;
