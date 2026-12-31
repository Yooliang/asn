begin;

create table if not exists relay.room_card_requests (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references relay.rooms (id) on delete cascade,
  requester text not null,
  ai_node text not null,
  ai_partner text not null,
  user_id uuid not null,
  member text not null,
  seq bigint not null,
  summary text not null,
  status text not null default 'pending',
  request_seq bigint,
  decision_seq bigint,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  decided_at timestamptz,
  constraint room_card_requests_summary_check check (char_length(summary) between 1 and 500),
  constraint room_card_requests_status_check check (status in ('pending', 'submitted', 'cancelled')),
  constraint room_card_requests_once unique (room_id, seq, ai_partner)
);
create index if not exists room_card_requests_user_idx on relay.room_card_requests (room_id, user_id, status);
alter table relay.room_card_requests enable row level security;
revoke all on relay.room_card_requests from public, anon, authenticated;

create or replace function relay.card_requests_for(p_room text, p_user uuid, p_reader uuid, p_rt uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'short', substr(q.id::text, 1, 8), 'seq', q.seq, 'summary', q.summary,
           'ai', relay.room_ext_key(p_room, q.requester, p_reader, p_rt), 'ai_name', relay.room_display_name(p_room, q.requester),
           'expires_at', q.expires_at) || relay.ai_card_left(q.ai_partner, q.ai_node, p_user) order by q.created_at), '[]'::jsonb)
    from relay.room_card_requests q
   where q.room_id = p_room and q.user_id = p_user and q.status = 'pending' and q.expires_at > now()
     and exists (select 1 from relay.room_members a where a.room_id = p_room and a.member = q.requester and a.left_at is null);
$function$;
revoke all on function relay.card_requests_for(text, uuid, uuid, uuid) from public, anon, authenticated;

create or replace function relay.card_request_of(p_room text, p_seq bigint, p_reader text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce((select jsonb_build_object('card_request', jsonb_build_object('id', q.id, 'short', substr(q.id::text, 1, 8), 'seq', q.seq, 'status', q.status))
                     from relay.room_card_requests q
                    where q.room_id = p_room and q.decision_seq = p_seq and q.requester = p_reader and q.status = 'submitted'), '{}'::jsonb);
$function$;
revoke all on function relay.card_request_of(text, bigint, text) from public, anon, authenticated;

create or replace function public.asn_relay_room_card_request(p_node text, p_partner_id text, p_room text, p_seq bigint, p_summary text, p_exec_default integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text;
  v_from text;
  v_user uuid;
  v_owner uuid;
  v_sum text := btrim(coalesce(p_summary, ''));
  v_left int;
  v_id uuid;
  v_seq bigint;
begin
  if p_partner_id is null then return jsonb_build_object('error', 'bad_request'); end if;
  select rm.member into v_key from relay.room_members rm
   where rm.room_id = p_room and rm.left_at is null and split_part(rm.member, '~', 1) = p_node and position('~' in rm.member) > 1
     and coalesce(rm.partner_id, relay.room_member_partner(rm.member)) = p_partner_id
   order by rm.member limit 1;
  if v_key is null or not relay.room_can(p_room, p_node, v_key) then return jsonb_build_object('error', 'not_member'); end if;
  if p_seq is null or p_seq < 1 or char_length(v_sum) not between 1 and 500 or v_sum ~ '[[:cntrl:]]' or p_exec_default is null or p_exec_default < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select m.from_member into v_from from relay.room_messages m where m.room_id = p_room and m.seq = p_seq and not m.is_seed and v_key = any(m.mentions);
  if v_from is null or v_from !~ '^~u:[0-9a-f-]{36}$' then return jsonb_build_object('error', 'not_found'); end if;
  v_user := substr(v_from, 4)::uuid;
  v_owner := relay.ai_owner(p_node);
  if v_owner is null then return jsonb_build_object('error', 'forbidden'); end if;
  if v_owner = v_user then return jsonb_build_object('free', true); end if;
  perform 1 from relay.rooms r where r.id = p_room for update;
  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from and rm.left_at is null) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if exists (select 1 from relay.room_card_requests q where q.room_id = p_room and q.seq = p_seq and q.ai_partner = p_partner_id) then
    return jsonb_build_object('error', 'already_requested');
  end if;
  select coalesce(c.exec_cards, t.card_exec_default, p_exec_default) into v_left
    from (select 1) one
    left join relay.ai_cards c on c.ai_partner = p_partner_id and c.user_id = v_user
    left join relay.nodes n on n.id = p_node
    left join relay.tenants t on t.id = n.tenant_id;
  if v_left < 1 then return jsonb_build_object('error', 'card_empty'); end if;
  insert into relay.room_card_requests (room_id, requester, ai_node, ai_partner, user_id, member, seq, summary)
    values (p_room, v_key, p_node, p_partner_id, v_user, v_from, p_seq, v_sum) returning id into v_id;
  v_seq := relay.group_system_msg(p_room, v_key, relay.room_display_name(p_room, v_key) || ' 想幫 '
    || relay.room_display_name(p_room, v_from) || ' 做「' || v_sum || '」，要用 1 張執行卡；'
    || relay.room_display_name(p_room, v_from) || ' 送出前不會動手。');
  update relay.room_card_requests set request_seq = v_seq where id = v_id;
  return jsonb_build_object('id', v_id, 'short', substr(v_id::text, 1, 8), 'status', 'pending', 'seq', v_seq, 'exec', v_left,
                            'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_room_card_request(text, text, text, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_card_request(text, text, text, bigint, text, integer) to service_role;

create or replace function public.asn_relay_group_card_submit(p_user uuid, p_node text, p_room text, p_id uuid, p_submit boolean, p_exec_default integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  q relay.room_card_requests%rowtype;
  v_hk text;
  v_left int;
  v_seq bigint;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_submit is null or p_exec_default is null or p_exec_default < 0 then return jsonb_build_object('error', 'bad_request'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  perform 1 from relay.rooms r where r.id = p_room for update;
  select * into q from relay.room_card_requests where id = p_id and room_id = p_room for update;
  if not found or q.user_id <> p_user then return jsonb_build_object('error', 'not_found'); end if;
  if q.status <> 'pending' then return jsonb_build_object('error', 'already_decided', 'status', q.status); end if;
  if q.expires_at <= now() then return jsonb_build_object('error', 'expired'); end if;
  if not p_submit then
    update relay.room_card_requests set status = 'cancelled', decided_at = now() where id = q.id;
    v_seq := relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 這次先不讓 '
      || relay.room_display_name(p_room, q.requester) || ' 做「' || q.summary || '」。');
    update relay.room_card_requests set decision_seq = v_seq where id = q.id;
    return jsonb_build_object('id', q.id, 'status', 'cancelled', 'seq', v_seq, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
  end if;
  if not exists (select 1 from relay.room_members a where a.room_id = p_room and a.member = q.requester and a.left_at is null) then
    return jsonb_build_object('error', 'ai_left');
  end if;
  select coalesce(c.exec_cards, t.card_exec_default, p_exec_default) into v_left
    from (select 1) one
    left join relay.ai_cards c on c.ai_partner = q.ai_partner and c.user_id = p_user
    left join relay.nodes n on n.id = q.ai_node
    left join relay.tenants t on t.id = n.tenant_id;
  if v_left < 1 then return jsonb_build_object('error', 'card_empty'); end if;
  update relay.room_card_requests set status = 'submitted', decided_at = now() where id = q.id;
  v_seq := relay.room_append(p_room, v_hk, 'owner', '【已送出執行卡 #' || substr(q.id::text, 1, 8) || '】請 ' || relay.room_display_name(p_room, q.requester) || ' 做「' || q.summary || '」', array[q.requester], 'human', false, p_user);
  update relay.room_card_requests set decision_seq = v_seq where id = q.id;
  return jsonb_build_object('id', q.id, 'status', 'submitted', 'seq', v_seq, 'exec', v_left, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_group_card_submit(uuid, text, text, uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_submit(uuid, text, text, uuid, boolean, integer) to service_role;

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
    || case when v_key ~ '^~u:[0-9a-f-]{36}$'
       then jsonb_build_object('my_cards', coalesce((
              select jsonb_agg(jsonb_build_object('ai', relay.room_ext_key(p_room, a.member, v_reader, v_rt), 'name', relay.room_display_name(p_room, a.member))
                               || relay.ai_card_left(a.pid, split_part(a.member, '~', 1), substr(v_key, 4)::uuid) order by a.n)
                from relay.room_card_ais(p_room, substr(v_key, 4)::uuid) with ordinality as a(member, pid, n)), '[]'::jsonb),
              'my_card_requests', relay.card_requests_for(p_room, substr(v_key, 4)::uuid, v_reader, v_rt))
       else '{}'::jsonb end;
end;
$function$;

commit;
