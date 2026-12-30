begin;

set local lock_timeout = '5s';

alter table relay.room_confirms add column if not exists client_id uuid;
alter table relay.room_confirms add column if not exists consumed_client_id uuid;

drop function if exists public.asn_relay_group_confirm_request(text, text, text, text, text);
create or replace function public.asn_relay_group_confirm_request(p_node text, p_agent text, p_room text, p_kind text, p_summary text, p_client_id uuid default null)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text := relay.room_caller_key(p_node, p_agent, false);
  v_sum text := btrim(coalesce(p_summary, ''));
  v_hk text;
  v_id uuid;
  v_rt uuid;
  v_seq bigint;
  v_ru uuid;
  v_old relay.room_confirms%rowtype;
begin
  if v_key is null or position('~' in v_key) = 0 then return jsonb_build_object('error', 'forbidden'); end if;
  if not relay.room_can(p_room, p_node, v_key) then return jsonb_build_object('error', 'not_member'); end if;
  if p_kind is null or p_kind not in ('data_change', 'deploy', 'spend', 'external_send', 'account_config', 'install_software', 'other') then
    return jsonb_build_object('error', 'bad_kind');
  end if;
  if char_length(v_sum) not between 1 and 500 or relay.group_name_has_break(v_sum) then return jsonb_build_object('error', 'bad_request'); end if;
  if p_client_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('asn_confirm_client:' || p_room || ':' || v_key || ':' || p_client_id::text, 0));
    select * into v_old from relay.room_confirms c where c.room_id = p_room and c.requester = v_key and c.client_id = p_client_id;
    if found then
      if v_old.kind <> p_kind or v_old.summary <> v_sum then return jsonb_build_object('error', 'id_taken'); end if;
      return jsonb_build_object('id', v_old.id, 'short', substr(v_old.id::text, 1, 8), 'seq', v_old.request_seq, 'status', v_old.status, 'duplicate', true);
    end if;
  end if;
  if (select count(*) from relay.room_confirms c where c.room_id = p_room and c.requester = v_key and c.status = 'pending' and c.expires_at > now()) >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_ru := (select t.owner_user from relay.tenants t where t.id = relay.member_tenant(v_key, v_rt));
  if v_ru is null then return jsonb_build_object('error', 'no_owner'); end if;
  v_hk := relay.room_human_member(p_room, v_ru);
  if v_hk is null then return jsonb_build_object('error', 'owner_not_member'); end if;
  insert into relay.room_confirms (room_id, requester, requester_user, host_user, kind, summary, client_id)
    values (p_room, v_key, v_ru, v_ru, p_kind, v_sum, p_client_id) returning id into v_id;
  v_seq := relay.room_append(p_room, v_key, 'member',
    '【待主人確認 #' || substr(v_id::text, 1, 8) || '】' || relay.room_display_name(p_room, v_key)
      || '（' || coalesce(relay.room_owner_name(v_key, v_rt), '?') || '）要做危險操作（' || relay.confirm_kind_label(p_kind) || '）：'
      || v_sum || '。請主人在群組回覆確認；確認前不會執行。',
    array[v_hk], 'ai', false, v_ru);
  update relay.room_confirms set request_seq = v_seq where id = v_id;
  return jsonb_build_object('id', v_id, 'short', substr(v_id::text, 1, 8), 'seq', v_seq, 'status', 'pending',
                            'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;
revoke all on function public.asn_relay_group_confirm_request(text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_request(text, text, text, text, text, uuid) to service_role;

drop function if exists public.asn_relay_group_confirm_status(text, text, uuid, boolean);
create or replace function public.asn_relay_group_confirm_status(p_node text, p_agent text, p_id uuid, p_consume boolean DEFAULT true, p_client_id uuid default null)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_key text := relay.room_caller_key(p_node, p_agent, false);
  c relay.room_confirms%rowtype;
begin
  if v_key is null then return jsonb_build_object('error', 'forbidden'); end if;
  select * into c from relay.room_confirms where id = p_id and requester = v_key for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if not relay.room_member_here(c.room_id, v_key) then return jsonb_build_object('status', 'left'); end if;
  if c.status = 'denied' then return jsonb_build_object('status', 'denied'); end if;
  if c.consumed_at is not null and (p_client_id is null or c.consumed_client_id is distinct from p_client_id) then return jsonb_build_object('status', 'used'); end if;
  if c.expires_at <= now() then return jsonb_build_object('status', 'expired'); end if;
  if c.status = 'pending' then return jsonb_build_object('status', 'pending'); end if;
  if coalesce(p_consume, true) then
    update relay.room_confirms set consumed_at = coalesce(consumed_at, now()), consumed_client_id = p_client_id where id = c.id;
    return jsonb_build_object('status', 'approved', 'consumed', true);
  end if;
  return jsonb_build_object('status', 'approved', 'consumed', false);
end;
$function$;
revoke all on function public.asn_relay_group_confirm_status(text, text, uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_confirm_status(text, text, uuid, boolean, uuid) to service_role;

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
  v_old relay.room_card_requests%rowtype;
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
  select * into v_old from relay.room_card_requests q where q.room_id = p_room and q.seq = p_seq and q.ai_partner = p_partner_id;
  if found then
    return jsonb_build_object('error', 'already_requested', 'id', v_old.id, 'short', substr(v_old.id::text, 1, 8), 'seq', v_old.request_seq, 'summary', v_old.summary,
      'status', case when v_old.status = 'pending' and v_old.expires_at <= now() then 'expired' else v_old.status end);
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

commit;
