begin;

alter table relay.room_card_log drop constraint if exists room_card_log_action_check;
alter table relay.room_card_log add constraint room_card_log_action_check check (action in ('use', 'grant', 'set'));
alter table relay.room_card_log drop constraint if exists room_card_log_amount_check;
alter table relay.room_card_log add constraint room_card_log_amount_check check (remaining >= 0 and (amount > 0 or (action = 'set' and amount = 0)));

create or replace function public.asn_relay_group_card_grant(p_user uuid, p_node text, p_room text, p_member text, p_ai_partner text, p_kind text,
  p_count integer, p_max integer, p_set boolean, p_ask_default integer, p_exec_default integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_hk text;
  v_ai text;
  v_target uuid;
  v_cur int;
  v_left int;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if p_kind is null or p_kind not in ('ask', 'exec') or p_set is null or p_count is null or p_max is null or p_max < 1
     or (p_set and (p_count < 0 or p_count > p_max)) or (not p_set and p_count < 1)
     or p_member is null or p_member !~ '^~u:[0-9a-f-]{36}$' or p_ai_partner is null
     or p_ask_default is null or p_ask_default < 0 or p_exec_default is null or p_exec_default < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_target := substr(p_member, 4)::uuid;
  if v_target = p_user then return jsonb_build_object('error', 'bad_request'); end if;
  perform 1 from relay.rooms r where r.id = p_room for update;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if not exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = p_member and rm.left_at is null) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select a.member into v_ai from relay.room_members a
   where a.room_id = p_room and a.left_at is null and position('~' in a.member) > 1
     and coalesce(a.partner_id, relay.room_member_partner(a.member)) = p_ai_partner
   order by a.member limit 1;
  if v_ai is null or not exists (select 1 from relay.partners p where p.partner_id = p_ai_partner) then return jsonb_build_object('error', 'not_found'); end if;
  if relay.ai_owner(split_part(v_ai, '~', 1)) is distinct from p_user then return jsonb_build_object('error', 'forbidden'); end if;
  insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
    select p_ai_partner, v_target, split_part(v_ai, '~', 1), coalesce(t.card_ask_default, p_ask_default), coalesce(t.card_exec_default, p_exec_default)
      from relay.nodes n join relay.tenants t on t.id = n.tenant_id where n.id = split_part(v_ai, '~', 1)
    on conflict (ai_partner, user_id) do nothing;
  select case when p_kind = 'ask' then c.ask_cards else c.exec_cards end into v_cur
    from relay.ai_cards c where c.ai_partner = p_ai_partner and c.user_id = v_target for update;
  if not p_set and v_cur + p_count > p_max then
    return jsonb_build_object('error', 'cards_over_max', 'max', p_max, 'remaining', v_cur);
  end if;
  update relay.ai_cards c
     set ask_cards = case when p_kind <> 'ask' then c.ask_cards when p_set then p_count else c.ask_cards + p_count end,
         exec_cards = case when p_kind <> 'exec' then c.exec_cards when p_set then p_count else c.exec_cards + p_count end,
         updated_at = now()
   where c.ai_partner = p_ai_partner and c.user_id = v_target
  returning case when p_kind = 'ask' then c.ask_cards else c.exec_cards end into v_left;
  insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor, actor_user)
    values (p_room, p_member, split_part(v_ai, '~', 1), p_ai_partner, p_kind, case when p_set then 'set' else 'grant' end,
      p_count, v_left, null, v_hk, p_user);
  perform relay.group_system_msg(p_room, v_hk,
    case when p_set
      then relay.room_display_name(p_room, v_hk) || ' 把 ' || relay.room_display_name(p_room, p_member) || ' 對 ' || relay.room_display_name(p_room, v_ai)
        || ' 的' || case when p_kind = 'ask' then '詢問卡' else '執行卡' end || '改成 ' || p_count || ' 張。'
      else relay.room_display_name(p_room, v_hk) || ' 幫 ' || relay.room_display_name(p_room, p_member) || ' 補了 ' || p_count || ' 張'
        || case when p_kind = 'ask' then '詢問卡' else '執行卡' end || '，給 ' || relay.room_display_name(p_room, v_ai) || ' 用。'
    end);
  return jsonb_build_object('remaining', v_left, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

revoke all on function public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_grant(uuid, text, text, text, text, text, integer, integer, boolean, integer, integer) to service_role;

commit;
