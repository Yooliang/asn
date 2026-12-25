begin;

drop function if exists relay.room_wake_filter(text, uuid, uuid, text[], text, integer, integer);
create or replace function relay.room_wake_filter(p_room text, p_sender_tenant uuid, p_room_tenant uuid, p_mentions text[])
 returns text[]
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text;
  v_out text[] := '{}';
begin
  foreach k in array coalesce(p_mentions, '{}') loop
    if k = '~owner' or k like '~u:%' then continue; end if;
    if relay.member_tenant(k, p_room_tenant) is not distinct from p_sender_tenant then continue; end if;
    if (select count(*) from relay.room_wakes w where w.target = k and w.room_id = p_room and w.at > now() - interval '1 hour') >= 10
       or (select count(*) from relay.room_wakes w where w.target = k and w.at > now() - interval '1 hour') >= 30 then
      v_out := v_out || k;
    else
      insert into relay.room_wakes (room_id, target, from_tenant) values (p_room, k, p_sender_tenant);
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.room_wake_filter(text, uuid, uuid, text[]) from public, anon, authenticated;

drop function if exists public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid, integer, integer);
CREATE OR REPLACE FUNCTION public.asn_relay_room_post(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
  v_trust text;
  v_seq bigint;
  v_mentions text[];
  v_rt uuid;
  v_st uuid;
  v_sup text[];
  v_human boolean;
begin
  if v_key is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  if not relay.room_can(p_room, p_node, v_key) then
    return jsonb_build_object('error', 'not_member');
  end if;
  if not p_owner and p_agent is not null and btrim(p_agent) <> ''
     and not exists (select 1 from relay.roster where node = p_node and name = p_agent) then
    return jsonb_build_object('error', 'unknown_agent');
  end if;
  v_trust := case when p_owner or public.asn_user_owns_node(p_signed_user, p_node)
                  then 'owner' else 'member' end;
  select coalesce(array_agg(s.m), array[]::text[]) into v_mentions from (
    select distinct q.rk as m from (
      select relay.room_resolve_key(p_room, x) as rk from unnest(coalesce(p_mentions, array[]::text[])) x
    ) q
    where q.rk is not null and q.rk <> v_key and relay.room_is_member(p_room, q.rk) order by q.rk limit 8
  ) s;
  select tenant_id into v_rt from relay.rooms where id = p_room;
  v_st := relay.member_tenant(v_key, v_rt);
  v_human := v_trust = 'owner' or v_key = '~owner' or v_key like '~u:%';
  v_sup := relay.room_wake_filter(p_room, v_st, v_rt, v_mentions);
  v_seq := relay.room_append(p_room, v_key, v_trust, p_body, v_mentions, case when v_human then 'human' else 'ai' end, false,
                             (select t.owner_user from relay.tenants t where t.id = v_st), now(), v_sup);
  update relay.room_members set read_seq = v_seq where room_id = p_room and member = v_key;
  return jsonb_build_object('seq', v_seq, 'from', v_key, 'bell_topics', to_jsonb(relay.room_bells(p_room)), 'suppressed', to_jsonb(v_sup),
                            'wake_limited', false);
end;
$function$;
revoke all on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid) to service_role;

drop function if exists public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer);
create or replace function public.asn_relay_room_post_reply(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_reply_to_seq bigint DEFAULT NULL::bigint)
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
  if v_key is not null and p_reply_to_seq is not null and relay.room_can(p_room, p_node, v_key) then
    select m.seq, m.from_member into v_reply, v_reply_from from relay.room_messages m
      where m.room_id = p_room and m.seq = p_reply_to_seq and m.from_kind is distinct from 'system';
  end if;
  if v_reply_from is not null and v_reply_from <> v_key and not (v_reply_from = any(v_mentions)) then
    v_mentions := array_prepend(v_reply_from, v_mentions);
  end if;
  v_res := public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user);
  if v_reply is not null and v_res ? 'seq' then
    update relay.room_messages set reply_to_seq = v_reply where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint) to service_role;

commit;
