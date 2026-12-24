begin;

alter table relay.room_card_log drop constraint if exists room_card_log_action_check;
alter table relay.room_card_log add constraint room_card_log_action_check check (action in ('use', 'grant', 'set', 'short', 'refund'));
alter table relay.room_card_log drop constraint if exists room_card_log_amount_check;
alter table relay.room_card_log add constraint room_card_log_amount_check check (remaining >= 0 and (amount > 0 or (action in ('set', 'short') and amount = 0)));
alter table relay.room_card_log drop constraint if exists room_card_log_seq_check;
alter table relay.room_card_log add constraint room_card_log_seq_check check ((action in ('use', 'short', 'refund')) = (seq is not null));
create unique index if not exists room_card_log_short_once on relay.room_card_log (room_id, seq, ai_partner) where action = 'short';
create unique index if not exists room_card_log_refund_once on relay.room_card_log (room_id, seq, ai_partner) where action = 'refund';

create or replace function relay.card_system_default(p_kind text)
 RETURNS integer LANGUAGE sql IMMUTABLE SET search_path to ''
AS $function$
  select case p_kind when 'ask' then 10 when 'exec' then 3 end;
$function$;

create or replace function relay.card_ledger_on_post()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_row jsonb;
  v_seen text[] := '{}';
  v_user uuid;
  v_who text;
  v_ai text;
  v_pid text;
  v_node text;
  v_owner uuid;
  v_left int;
begin
  v_row := to_jsonb(new);
  if v_row->>'from_kind' is distinct from 'human' or coalesce((v_row->>'is_seed')::boolean, false) or cardinality(new.mentions) = 0 then return null; end if;
  if new.from_member !~ '^~u:[0-9a-f-]{36}$' then return null; end if;
  v_user := substr(new.from_member, 4)::uuid;
  v_who := '~u:' || v_user::text;
  for v_ai in select distinct k from unnest(new.mentions) k
               where position('~' in k) > 1 and not coalesce(v_row->'suppressed' ? k, false) order by k loop
    select coalesce(rm.partner_id, relay.room_member_partner(rm.member)) into v_pid
      from relay.room_members rm where rm.room_id = new.room_id and rm.member = v_ai and rm.left_at is null;
    continue when v_pid is null or v_pid = any(v_seen);
    v_seen := v_seen || v_pid;
    continue when exists (select 1 from relay.room_confirms c
                           where c.room_id = new.room_id and c.requester = v_ai and c.decided_by_user = v_user
                             and c.decision_seq is null and c.status in ('approved', 'denied'));
    continue when exists (select 1 from relay.room_card_requests q
                           where q.room_id = new.room_id and q.requester = v_ai and q.user_id = v_user
                             and q.decision_seq is null and q.status = 'submitted');
    v_node := split_part(v_ai, '~', 1);
    v_owner := relay.ai_owner(v_node);
    continue when v_owner is null or v_owner = v_user;
    continue when not exists (select 1 from relay.partners p where p.partner_id = v_pid);
    insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
      select v_pid, v_user, v_node, coalesce(t.card_ask_default, relay.card_system_default('ask')), coalesce(t.card_exec_default, relay.card_system_default('exec'))
        from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = v_node
      on conflict (ai_partner, user_id) do nothing;
    update relay.ai_cards c set ask_cards = c.ask_cards - 1, updated_at = now()
     where c.ai_partner = v_pid and c.user_id = v_user and c.ask_cards > 0
    returning c.ask_cards into v_left;
    if found then
      insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
        values (new.room_id, v_who, v_node, v_pid, 'ask', 'use', 1, v_left, new.seq, v_ai, v_owner)
      on conflict do nothing;
    else
      insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
        values (new.room_id, v_who, v_node, v_pid, 'ask', 'short', 0, 0, new.seq, v_ai, v_owner)
      on conflict do nothing;
    end if;
  end loop;
  return null;
end;
$function$;

drop trigger if exists room_messages_card_ledger on relay.room_messages;
create trigger room_messages_card_ledger after insert on relay.room_messages
  for each row execute function relay.card_ledger_on_post();

create or replace function relay.card_state(p_room text, p_seq bigint, p_pid text)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
  select coalesce((
    select jsonb_build_object('card_state',
             case when bool_or(l.card = 'exec' and l.action = 'use') then 'exec'
                  when bool_or(l.action = 'short') then 'short'
                  when bool_or(l.card = 'ask' and l.action = 'use') then 'ask' end)
      from relay.room_card_log l
     where l.room_id = p_room and l.seq = p_seq and l.ai_partner = p_pid and l.action in ('use', 'short')
    having count(*) > 0), '{}'::jsonb);
$function$;

create or replace function public.asn_relay_room_card_use(p_node text, p_partner_id text, p_room text, p_seq bigint, p_kind text, p_ask_default integer, p_exec_default integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text;
  v_from text;
  v_user uuid;
  v_owner uuid;
  v_left int;
  v_done int;
begin
  if p_partner_id is null then return jsonb_build_object('error', 'bad_request'); end if;
  select rm.member into v_key from relay.room_members rm
   where rm.room_id = p_room and rm.left_at is null and split_part(rm.member, '~', 1) = p_node and position('~' in rm.member) > 1
     and coalesce(rm.partner_id, relay.room_member_partner(rm.member)) = p_partner_id
   order by rm.member limit 1;
  if v_key is null or not relay.room_can(p_room, p_node, v_key) then return jsonb_build_object('error', 'not_member'); end if;
  if p_kind is null or p_kind not in ('ask', 'exec') or p_seq is null or p_seq < 1
     or p_ask_default is null or p_ask_default < 0 or p_exec_default is null or p_exec_default < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select m.from_member into v_from from relay.room_messages m where m.room_id = p_room and m.seq = p_seq and not m.is_seed and v_key = any(m.mentions);
  if v_from is null or v_from !~ '^~u:[0-9a-f-]{36}$' then return jsonb_build_object('error', 'not_found'); end if;
  v_user := substr(v_from, 4)::uuid;
  v_owner := relay.ai_owner(p_node);
  if v_owner is null then return jsonb_build_object('error', 'forbidden'); end if;
  if v_owner = v_user then return jsonb_build_object('free', true); end if;
  perform 1 from relay.rooms r where r.id = p_room for update;
  select l.remaining into v_done from relay.room_card_log l
   where l.room_id = p_room and l.seq = p_seq and l.card = p_kind and l.action = 'use' and l.ai_partner = p_partner_id;
  if found then return jsonb_build_object('remaining', v_done, 'repeat', true); end if;
  if exists (select 1 from relay.room_card_log l
              where l.room_id = p_room and l.seq = p_seq and l.ai_partner = p_partner_id and l.action = 'short') then
    return jsonb_build_object('error', 'card_empty');
  end if;
  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from and rm.left_at is null) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (select 1 from relay.partners p where p.partner_id = p_partner_id) then return jsonb_build_object('error', 'not_member'); end if;
  insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
    select p_partner_id, v_user, p_node, coalesce(t.card_ask_default, p_ask_default), coalesce(t.card_exec_default, p_exec_default)
      from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = p_node
    on conflict (ai_partner, user_id) do nothing;
  perform 1 from relay.ai_cards c where c.ai_partner = p_partner_id and c.user_id = v_user for update;
  update relay.ai_cards c
     set ask_cards = case when p_kind = 'ask' then c.ask_cards - 1 else c.ask_cards end,
         exec_cards = case when p_kind = 'exec' then c.exec_cards - 1 else c.exec_cards end,
         updated_at = now()
   where c.ai_partner = p_partner_id and c.user_id = v_user
     and (case when p_kind = 'ask' then c.ask_cards else c.exec_cards end) > 0
  returning case when p_kind = 'ask' then c.ask_cards else c.exec_cards end into v_left;
  if not found then return jsonb_build_object('error', 'card_empty'); end if;
  insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
    values (p_room, v_from, p_node, p_partner_id, p_kind, 'use', 1, v_left, p_seq, v_key, v_owner);
  if p_kind = 'exec'
     and exists (select 1 from relay.room_card_log l
                  where l.room_id = p_room and l.seq = p_seq and l.ai_partner = p_partner_id and l.card = 'ask' and l.action = 'use')
     and not exists (select 1 from relay.room_card_log l
                      where l.room_id = p_room and l.seq = p_seq and l.ai_partner = p_partner_id and l.action = 'refund') then
    update relay.ai_cards c set ask_cards = c.ask_cards + 1, updated_at = now()
     where c.ai_partner = p_partner_id and c.user_id = v_user
    returning c.ask_cards into v_done;
    insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
      values (p_room, v_from, p_node, p_partner_id, 'ask', 'refund', 1, v_done, p_seq, v_key, v_owner);
    return jsonb_build_object('remaining', v_left, 'refunded', true);
  end if;
  return jsonb_build_object('remaining', v_left);
end;
$function$;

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

revoke all on function relay.card_system_default(text) from public, anon, authenticated;
revoke all on function relay.card_ledger_on_post() from public, anon, authenticated;
revoke all on function relay.card_state(text, bigint, text) from public, anon, authenticated;

commit;
