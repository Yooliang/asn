begin;

set local lock_timeout = '5s';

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

drop function if exists relay.exec_card_free(text, text, uuid, integer);

commit;
