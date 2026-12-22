begin;

create table if not exists relay.room_card_log (
  id bigint generated always as identity primary key,
  room_id text not null references relay.rooms (id) on delete cascade,
  member text not null,
  ai_node text not null,
  ai_partner text not null,
  card text not null,
  action text not null,
  amount integer not null,
  remaining integer not null,
  seq bigint,
  actor text not null,
  actor_user uuid,
  at timestamptz not null default now(),
  constraint room_card_log_card_check check (card in ('ask', 'exec')),
  constraint room_card_log_action_check check (action in ('use', 'grant')),
  constraint room_card_log_amount_check check (amount > 0 and remaining >= 0),
  constraint room_card_log_seq_check check ((action = 'use') = (seq is not null))
);
create unique index if not exists room_card_log_use_once on relay.room_card_log (room_id, seq, card, ai_partner) where action = 'use';
create index if not exists room_card_log_member_idx on relay.room_card_log (room_id, member, at);
alter table relay.room_card_log enable row level security;
revoke all on relay.room_card_log from public, anon, authenticated;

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
  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from and rm.left_at is null) then
    return jsonb_build_object('error', 'forbidden');
  end if;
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
  perform relay.group_system_msg(p_room, v_key, relay.room_display_name(p_room, v_key) || ' 用了 '
    || relay.room_display_name(p_room, v_from) || ' 1 張' || case when p_kind = 'ask' then '詢問卡' else '執行卡' end || '。');
  return jsonb_build_object('remaining', v_left, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_room_card_use(text, text, text, bigint, text, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_card_use(text, text, text, bigint, text, integer, integer) to service_role;

commit;
