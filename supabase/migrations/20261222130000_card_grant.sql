begin;

create or replace function public.asn_relay_group_card_grant(p_user uuid, p_node text, p_room text, p_member text, p_ai_partner text, p_kind text, p_count integer, p_max integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  v_ask int;
  v_exec int;
  v_ai text;
  v_cur int;
  v_left int;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_kind is null or p_kind not in ('ask', 'exec') or p_count is null or p_count < 1 or p_max is null or p_max < 1
     or p_member is null or p_ai_partner is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  select rm.ask_cards, rm.exec_cards into v_ask, v_exec
    from relay.room_members rm
   where rm.room_id = p_room and rm.member = p_member and rm.left_at is null and rm.invited_by = p_user
   for update;
  if not found then return jsonb_build_object('error', 'forbidden'); end if;
  if (case when p_kind = 'ask' then v_ask else v_exec end) is null then return jsonb_build_object('error', 'no_cards'); end if;
  select a.member into v_ai from relay.room_members a
   where a.room_id = p_room and a.left_at is null and position('~' in a.member) > 1
     and coalesce(a.partner_id, relay.room_member_partner(a.member)) = p_ai_partner
     and public.asn_user_owns_node(p_user, split_part(a.member, '~', 1))
   order by a.member limit 1;
  if v_ai is null then return jsonb_build_object('error', 'not_found'); end if;
  insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards)
    values (p_room, p_member, split_part(v_ai, '~', 1), p_ai_partner, coalesce(v_ask, 0), coalesce(v_exec, 0))
    on conflict (room_id, member, ai_node, ai_partner) do nothing;
  select case when p_kind = 'ask' then c.ask_cards else c.exec_cards end into v_cur
    from relay.room_cards c
   where c.room_id = p_room and c.member = p_member and c.ai_node = split_part(v_ai, '~', 1) and c.ai_partner = p_ai_partner;
  if v_cur + p_count > p_max then return jsonb_build_object('error', 'cards_over_max', 'max', p_max, 'remaining', v_cur); end if;
  update relay.room_cards c
     set ask_cards = case when p_kind = 'ask' then c.ask_cards + p_count else c.ask_cards end,
         exec_cards = case when p_kind = 'exec' then c.exec_cards + p_count else c.exec_cards end,
         updated_at = now()
   where c.room_id = p_room and c.member = p_member and c.ai_node = split_part(v_ai, '~', 1) and c.ai_partner = p_ai_partner
  returning case when p_kind = 'ask' then c.ask_cards else c.exec_cards end into v_left;
  insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
    values (p_room, p_member, split_part(v_ai, '~', 1), p_ai_partner, p_kind, 'grant', p_count, v_left, null, v_hk, p_user);
  perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 幫 '
    || relay.room_display_name(p_room, p_member) || ' 補了 ' || p_count || ' 張' || case when p_kind = 'ask' then '詢問卡' else '執行卡' end
    || '，給 ' || relay.room_display_name(p_room, v_ai) || ' 用。');
  return jsonb_build_object('remaining', v_left, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer) to service_role;

commit;
