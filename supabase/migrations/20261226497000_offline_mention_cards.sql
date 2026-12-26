begin;

set local lock_timeout = '5s';

create or replace function relay.room_offline_stand_in(p_room text, p_sender_tenant uuid, p_room_tenant uuid, p_mentions text[], p_sender text, p_ask_default integer, p_exec_default integer)
 returns text[]
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text;
begin
  if cardinality(p_mentions) = 0 or p_sender not like '~%'
     or exists (select 1 from unnest(p_mentions) x where x like '~%' or (relay.room_member_presence(x)->>'online')::boolean) then
    return '{}';
  end if;
  for k in
    select m.member from relay.room_members m
     where m.room_id = p_room and m.left_at is null and m.member not like '~%' and m.member <> all(p_mentions)
       and (relay.room_member_presence(m.member)->>'online')::boolean
     order by relay.member_tenant(m.member, p_room_tenant) is not distinct from p_sender_tenant desc,
              relay.room_display_name(p_room, m.member) collate "C", m.member collate "C"
  loop
    if cardinality(relay.room_wake_filter(p_room, p_sender_tenant, p_room_tenant, array[k], p_sender, p_ask_default, p_exec_default)) = 0 then
      return array[k];
    end if;
  end loop;
  return '{}';
end;
$function$;
revoke all on function relay.room_offline_stand_in(text, uuid, uuid, text[], text, integer, integer) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.asn_relay_room_post(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer)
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
  v_sup := relay.room_wake_filter(p_room, v_st, v_rt, v_mentions, v_key, p_ask_default, p_exec_default);
  v_mentions := v_mentions || relay.room_offline_stand_in(p_room, v_st, v_rt, v_mentions, v_key, p_ask_default, p_exec_default);
  v_seq := relay.room_append(p_room, v_key, v_trust, p_body, v_mentions, case when v_human then 'human' else 'ai' end, false,
                             (select t.owner_user from relay.tenants t where t.id = v_st), now(), v_sup);
  update relay.room_members set read_seq = v_seq where room_id = p_room and member = v_key;
  return jsonb_build_object('seq', v_seq, 'from', v_key, 'bell_topics', to_jsonb(relay.room_bells(p_room)), 'suppressed', to_jsonb(v_sup),
                            'wake_limited', false);
end;
$function$;
revoke all on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid, integer, integer) to service_role;

commit;
