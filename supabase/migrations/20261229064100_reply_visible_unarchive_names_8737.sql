begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_room_post_reply(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_reply_to_seq bigint DEFAULT NULL::bigint, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer, p_client_id uuid DEFAULT NULL::uuid, p_reply jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
  v_reply bigint;
  v_reply_from text;
  v_mentions text[] := coalesce(p_mentions, array[]::text[]);
  v_res jsonb;
begin
  if p_client_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('asn_room_post_client:' || coalesce(p_room, '') || ':' || coalesce(p_node, '') || ':' || p_client_id::text, 0));
    v_res := public.asn_relay_room_post_lookup(p_node, p_room, p_client_id);
    if v_res is not null then
      return v_res;
    end if;
  end if;
  if v_key is not null and p_reply_to_seq is not null and relay.room_can(p_room, p_node, v_key) then
    select m.seq, m.from_member into v_reply, v_reply_from from relay.room_messages m
      join relay.room_members rm on rm.room_id = p_room and rm.member = v_key
      where m.room_id = p_room and m.seq = p_reply_to_seq and m.from_kind is distinct from 'system'
        and m.seq > rm.visible_from_seq;
  end if;
  if v_reply_from is not null and v_reply_from <> v_key and not (v_reply_from = any(v_mentions)) then
    v_mentions := array_prepend(v_reply_from, v_mentions);
  end if;
  v_res := public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user, p_ask_default, p_exec_default);
  if v_reply is not null and v_res ? 'seq' then
    update relay.room_messages set reply_to_seq = v_reply where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  if p_client_id is not null and v_res ? 'seq' then
    update relay.room_messages set client_node = p_node, client_id = p_client_id, client_reply = p_reply
      where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb) to service_role;

create or replace function public.asn_relay_partner_archive(p_actor text, p_signed_user uuid, p_node text, p_name text, p_partner_id text, p_archived boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_key text;
  v_name text := p_name;
  v_offline boolean;
begin
  if p_archived is null or p_node is null
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (v_name is null or char_length(v_name) not between 1 and 80)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t
                   and public.asn_user_owns_node(p_signed_user, p_node)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_partner_id is not null then
    select coalesce(p.current_name, (select n.name from relay.partner_names n where n.partner_id = p.partner_id order by n.renamed_at desc limit 1))
      into v_name from relay.partners p
      where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t;
    if not found or v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_key := p_partner_id;
  else
    v_key := relay.partner_resolve(p_node, v_name, true);
    select p.partner_id into v_key from relay.partners p
      where p.partner_id = v_key and p.tenant_id is not distinct from v_t;
    if v_key is null then
      v_key := 'n:' || p_node || '/' || v_name;
    end if;
  end if;
  if public.asn_relay_is_reserved_name(v_name) or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then
    return jsonb_build_object('error', 'protected');
  end if;
  if not p_archived then
    delete from relay.partner_archives where tenant_id is not distinct from v_t
      and (key = v_key
           or (key = 'n:' || p_node || '/' || v_name and coalesce(relay.partner_resolve(p_node, v_name, true), v_key) = v_key)
           or exists (select 1 from relay.partner_names n where n.partner_id = v_key
                        and key = 'n:' || p_node || '/' || n.name
                        and coalesce(relay.partner_resolve(p_node, n.name, true), v_key) = v_key));
    return jsonb_build_object('ok', true, 'archived', false);
  end if;
  if p_partner_id is null and not exists (select 1 from relay.roster where node = p_node and name = v_name) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if (select count(*) from relay.partner_archives where tenant_id is not distinct from v_t) >= 500
     and not exists (select 1 from relay.partner_archives where tenant_id is not distinct from v_t and key = v_key) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_offline := not exists (select 1 from relay.roster where node = p_node and name = v_name and seen_at > now() - relay.online_window());
  insert into relay.partner_archives (tenant_id, key, node, name, was_offline, archived_by)
    values (v_t, v_key, p_node, v_name, v_offline, p_actor)
    on conflict (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key)
    do update set was_offline = excluded.was_offline, archived_by = excluded.archived_by, archived_at = now(), name = excluded.name;
  return jsonb_build_object('ok', true, 'archived', true);
end;
$function$;
revoke all on function public.asn_relay_partner_archive(text, uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_archive(text, uuid, text, text, text, boolean) to service_role;

commit;
