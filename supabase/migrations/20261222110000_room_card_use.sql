begin;

create table if not exists relay.room_card_log (
  id bigint generated always as identity primary key,
  room_id text not null references relay.rooms (id) on delete cascade,
  member text not null,
  card text not null,
  action text not null,
  amount integer not null,
  remaining integer not null,
  seq bigint,
  actor text not null,
  actor_partner text,
  actor_user uuid,
  at timestamptz not null default now(),
  constraint room_card_log_card_check check (card in ('ask', 'exec')),
  constraint room_card_log_action_check check (action in ('use', 'grant')),
  constraint room_card_log_amount_check check (amount > 0 and remaining >= 0),
  constraint room_card_log_seq_check check ((action = 'use') = (seq is not null))
);
create unique index if not exists room_card_log_use_once on relay.room_card_log (room_id, seq, card, actor_partner) where action = 'use';
create index if not exists room_card_log_member_idx on relay.room_card_log (room_id, member, at);
alter table relay.room_card_log enable row level security;
revoke all on relay.room_card_log from public, anon, authenticated;

create or replace function public.asn_relay_room_card_use(p_node text, p_partner_id text, p_room text, p_seq bigint, p_kind text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text;
  v_rt uuid;
  v_ru uuid;
  v_from text;
  v_left int;
  v_done int;
begin
  if p_partner_id is null then return jsonb_build_object('error', 'bad_request'); end if;
  select rm.member into v_key from relay.room_members rm
   where rm.room_id = p_room and rm.left_at is null and split_part(rm.member, '~', 1) = p_node and position('~' in rm.member) > 1
     and coalesce(rm.partner_id, relay.room_member_partner(rm.member)) = p_partner_id
   order by rm.member limit 1;
  if v_key is null or not relay.room_can(p_room, p_node, v_key) then return jsonb_build_object('error', 'not_member'); end if;
  if p_kind is null or p_kind not in ('ask', 'exec') or p_seq is null or p_seq < 1 then return jsonb_build_object('error', 'bad_request'); end if;
  select m.from_member into v_from from relay.room_messages m where m.room_id = p_room and m.seq = p_seq and not m.is_seed and v_key = any(m.mentions);
  if v_from is null or v_from not like '~u:%' then return jsonb_build_object('error', 'not_found'); end if;
  perform 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_from for update;
  select l.remaining into v_done from relay.room_card_log l
   where l.room_id = p_room and l.seq = p_seq and l.card = p_kind and l.action = 'use' and l.actor_partner = p_partner_id;
  if found then return jsonb_build_object('remaining', v_done, 'repeat', true); end if;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_ru := (select t.owner_user from relay.tenants t where t.id = relay.member_tenant(v_key, v_rt));
  if v_ru is null or not exists (
    select 1 from relay.room_members rm
    where rm.room_id = p_room and rm.member = v_from and rm.left_at is null and rm.invited_by = v_ru
  ) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if (select case when p_kind = 'ask' then rm.ask_cards else rm.exec_cards end from relay.room_members rm
      where rm.room_id = p_room and rm.member = v_from) is null then
    return jsonb_build_object('error', 'no_cards');
  end if;
  update relay.room_members rm
     set ask_cards = case when p_kind = 'ask' then rm.ask_cards - 1 else rm.ask_cards end,
         exec_cards = case when p_kind = 'exec' then rm.exec_cards - 1 else rm.exec_cards end
   where rm.room_id = p_room and rm.member = v_from
     and (case when p_kind = 'ask' then rm.ask_cards else rm.exec_cards end) > 0
  returning case when p_kind = 'ask' then rm.ask_cards else rm.exec_cards end into v_left;
  if not found then return jsonb_build_object('error', 'card_empty'); end if;
  insert into relay.room_card_log (room_id, member, card, action, amount, remaining, seq, actor, actor_partner, actor_user)
    values (p_room, v_from, p_kind, 'use', 1, v_left, p_seq, v_key, p_partner_id, v_ru);
  perform relay.group_system_msg(p_room, v_key, relay.room_display_name(p_room, v_key) || ' 用了 '
    || relay.room_display_name(p_room, v_from) || ' 1 張' || case when p_kind = 'ask' then '詢問卡' else '執行卡' end || '。');
  return jsonb_build_object('remaining', v_left, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_room_card_use(text, text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.asn_relay_room_card_use(text, text, text, bigint, text) to service_role;

commit;
