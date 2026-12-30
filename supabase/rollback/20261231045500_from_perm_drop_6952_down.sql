begin;

set local lock_timeout = '5s';

alter table relay.room_messages add column if not exists from_perm text;
alter table relay.room_messages drop constraint if exists room_messages_from_perm_check;
alter table relay.room_messages add constraint room_messages_from_perm_check check (from_perm is null or from_perm in ('view', 'ask', 'do'));

create or replace function relay.room_reader_perm(p_room text, p_from text, p_perm text, p_reader_node text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select case when m.ai_note is not null and public.asn_user_owns_node(m.invited_by, p_reader_node)
              then jsonb_build_object('from_note', m.ai_note) else '{}'::jsonb end
  from (select 1) one
  left join relay.room_members m on m.room_id = p_room and m.member = p_from;
$function$;
revoke all on function relay.room_reader_perm(text, text, text, text) from public, anon, authenticated;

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
  v_pid text;
  v_seen bigint;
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
  if v_ai then
    select coalesce(m.partner_id, relay.room_member_partner(m.member)) into v_pid from relay.room_members m where m.room_id = p_room and m.member = v_key;
  end if;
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
         || case when v_ai and s.from_kind = 'human' then relay.card_request_of(p_room, s.seq, v_key) else '{}'::jsonb end
         || case when v_ai and s.from_member ~ '^~u:[0-9a-f-]{36}$' and v_pid is not null
                   and relay.ai_owner(p_node) is distinct from substr(s.from_member, 4)::uuid
              then (select jsonb_build_object('from_ask_cards', l->'ask', 'from_exec_cards', l->'exec')
                      from relay.ai_card_left(v_pid, p_node, substr(s.from_member, 4)::uuid) l)
              else '{}'::jsonb end
         || case when v_ai and v_pid is not null then relay.card_state(p_room, s.seq, v_pid) else '{}'::jsonb end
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
  if coalesce(p_mark, p_since is null and not coalesce(p_tail, false)) then
    update relay.room_members set read_seq = greatest(read_seq, v_max), read_by_node = case when v_ai then p_node end
     where room_id = p_room and member = v_key and (read_seq < v_max or (v_ai and read_by_node is distinct from p_node))
     returning read_seq into v_seen;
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
    || case when v_seen is not null and v_key ~ '^~u:[0-9a-f-]{36}$' then jsonb_build_object('seen_seq', v_seen) else '{}'::jsonb end
    || case when v_key ~ '^~u:[0-9a-f-]{36}$'
       then jsonb_build_object('my_cards', coalesce((
              select jsonb_agg(jsonb_build_object('ai', relay.room_ext_key(p_room, a.member, v_reader, v_rt), 'name', relay.room_display_name(p_room, a.member))
                               || relay.ai_card_left(a.pid, split_part(a.member, '~', 1), substr(v_key, 4)::uuid) order by a.n)
                from relay.room_card_ais(p_room, substr(v_key, 4)::uuid) with ordinality as a(member, pid, n)), '[]'::jsonb),
              'my_card_requests', relay.card_requests_for(p_room, substr(v_key, 4)::uuid, v_reader, v_rt))
       else '{}'::jsonb end;
end;
$function$;

create or replace function relay.room_members_view(p_room text, p_reader uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with mem as materialized (
    select m.member, m.member_ref, m.role, m.joined_at, m.joined_via, m.allow_others,
           m.left_at is null as here, least(m.first_joined_at, m.joined_at) as since,
           case when m.left_at is null then coalesce(m.partner_id, relay.room_member_partner(m.member)) end as pid,
           m.member = '~owner' or m.member like '~u:%' as human,
           split_part(m.member, '~', 1) as node,
           relay.member_tenant(m.member, r.tenant_id) as mt,
           relay.room_display_name(p_room, m.member) as name
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room
      and (m.left_at is null or m.member = '~owner' or m.member like '~u:%' or position('~' in m.member) = 0
           or lower(coalesce(nullif(btrim(m.display_name), ''), substr(m.member, position('~' in m.member) + 1))) in (
             select lower(coalesce(nullif(btrim(c.display_name), ''), substr(c.member, position('~' in c.member) + 1)))
             from relay.room_members c where c.room_id = p_room and c.left_at is null))
  ), nod as materialized (
    select n.id, n.kind, n.role, nullif(btrim(n.name), '') as name,
           case when n.id in (select h.node from mem h where h.here) then n.status = 'active' and coalesce(case
             when exists (select 1 from relay.asn_presence p where p.node = n.id and relay.presence_live(p.updated_at, p.live_until))
               then relay.node_cap_fresh(n.id, 'room_perm')
             else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end, false) end as room_perm
    from relay.nodes n
    where n.id in (select k.node from mem k)
  ), named as (
    select k.*, n.kind as nkind, n.role as nrole, n.name as nname, n.room_perm, t.owner_name,
           k.mt is not distinct from p_reader as mine,
           k.name || '（' || coalesce(t.owner_name, '?') || '）' as owned
    from mem k
    left join nod n on n.id = k.node
    left join relay.tenants t on t.id = k.mt
  ), based as (
    select k.*, case when k.human then k.name when not k.mine then k.owned
                     when k.nname is distinct from k.name then k.name || coalesce('（' || k.nname || '）', '') else k.name end as base
    from named k
  ), numbered as (
    select k.*, row_number() over (partition by k.human, lower(k.base) order by k.since, k.member)::integer as no
    from based k
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'key', case when x.mine then x.member else 'x:' || x.member_ref::text end,
      'name', x.name,
      'role', x.role,
      'kind', case when x.mine then case when x.human then 'owner' when position('~' in x.member) > 0 then 'window' else coalesce(x.nkind, 'other') end
                   when x.human then 'human' else 'ai' end,
      'member_kind', case when x.human then 'human' else 'ai' end,
      'owner_name', x.owner_name,
      'label', case when x.human then x.name else x.owned end,
      'display_label', relay.room_label_numbered(x.name, x.base, x.no, x.human),
      'allow_others', case when not x.human then x.allow_others end,
      'mine', x.mine)
    || relay.room_member_presence(x.member)
    || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb)
    || case when x.mine then jsonb_build_object('node_role', case when x.human then 'owner' else coalesce(x.nrole, 'member') end, 'joined_via', x.joined_via)
              || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid)) else '{}'::jsonb end
    || jsonb_strip_nulls(jsonb_build_object('room_perm', case when not x.human then coalesce(x.room_perm, false) end))
    order by x.joined_at, x.member), '[]'::jsonb)
  from numbered x
  where x.here;
$function$;

drop function if exists relay.room_reader_perm(text, text, text);

commit;
