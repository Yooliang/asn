begin;

set local lock_timeout = '5s';

alter table relay.ai_cards add column if not exists exec_blocked_at timestamptz;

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
  if p_seq is null or p_seq < 1 or char_length(v_sum) not between 1 and 500 or relay.group_name_has_break(v_sum) or p_exec_default is null or p_exec_default < 0 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select m.from_member into v_from from relay.room_messages m where m.room_id = p_room and m.seq = p_seq and not m.is_seed and v_key = any(m.mentions);
  if v_from is null or v_from !~ '^~u:[0-9a-f-]{36}$' then return jsonb_build_object('error', 'not_found'); end if;
  v_user := substr(v_from, 4)::uuid;
  v_owner := relay.ai_owner(p_node);
  if v_owner is null then return jsonb_build_object('error', 'no_owner'); end if;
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
  if v_left < 1 then
    update relay.ai_cards c set exec_blocked_at = now() where c.ai_partner = p_partner_id and c.user_id = v_user;
    return jsonb_build_object('error', 'card_empty');
  end if;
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

create or replace function public.asn_relay_group_card_empty_list(p_user uuid, p_node text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path to ''
AS $function$
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  return jsonb_build_object('rows', coalesce((
    select jsonb_agg(jsonb_build_object(
             'member', relay.card_member_key(p_node, g.room, x.user_id), 'name', relay.person_name(x.user_id), 'ai_name', x.ai_name, 'partner_id', x.partner_id,
             'ask', x.ask, 'exec', x.exec, 'empty', x.empty, 'empty_at', x.empty_at, 'room', g.room)
           order by x.empty_at desc nulls last, x.user_id, x.partner_id)
      from (
        select c.user_id, c.ai_partner partner_id, p.current_name ai_name,
               c.ask_cards ask, c.exec_cards exec,
               to_jsonb(array_remove(array[case when e.ask_at is not null then 'ask' end, case when e.exec_at is not null then 'exec' end], null)) empty,
               greatest(e.ask_at, e.exec_at) empty_at
          from relay.ai_cards c
          join relay.partners p on p.partner_id = c.ai_partner
          join relay.tenants o on o.id = p.tenant_id and o.owner_user = p_user
          cross join lateral (
            select case when c.ask_cards = 0 then max(l.at) filter (where l.card = 'ask') end ask_at,
                   case when c.exec_cards = 0 then greatest(max(l.at) filter (where l.card = 'exec'), c.exec_blocked_at) end exec_at
              from relay.room_card_log l
             where l.ai_partner = c.ai_partner and l.member = '~u:' || c.user_id::text and l.action in ('use', 'short')) e
         where c.user_id <> p_user and (e.ask_at is not null or e.exec_at is not null)
         order by 7 desc nulls last
         limit 200
      ) x
      cross join lateral (select relay.card_grant_room(p_user, x.user_id, x.partner_id) room) g), '[]'::jsonb));
end;
$function$;
revoke all on function public.asn_relay_group_card_empty_list(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_group_card_empty_list(uuid, text) to service_role;

commit;
