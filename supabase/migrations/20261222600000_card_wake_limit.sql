begin;

alter table relay.room_wakes add column if not exists from_member text;
alter table relay.room_wakes add column if not exists card boolean not null default false;
create index if not exists room_wakes_card_idx on relay.room_wakes (partner_id, from_member, at) where card;

drop function if exists relay.room_wake_filter(text, uuid, uuid, text[]);
create or replace function relay.room_wake_filter(p_room text, p_sender_tenant uuid, p_room_tenant uuid, p_mentions text[], p_sender text, p_ask_default integer, p_exec_default integer)
 returns text[]
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text;
  v_out text[] := '{}';
  v_pid text;
  v_owner uuid;
  v_user uuid;
  v_left jsonb;
  v_total integer;
  v_since timestamptz;
  v_used integer;
begin
  foreach k in array coalesce(p_mentions, '{}') loop
    if k = '~owner' or k like '~u:%' then continue; end if;
    if relay.member_tenant(k, p_room_tenant) is not distinct from p_sender_tenant then continue; end if;
    v_pid := null;
    v_total := null;
    if p_sender ~ '^~u:[0-9a-f-]{36}$' and p_ask_default is not null and p_exec_default is not null
       and p_ask_default >= 0 and p_exec_default >= 0 and position('~' in k) > 1 then
      select coalesce(m.partner_id, relay.room_member_partner(m.member)) into v_pid
        from relay.room_members m where m.room_id = p_room and m.member = k and m.left_at is null;
      v_owner := relay.ai_owner(split_part(k, '~', 1));
      v_user := substr(p_sender, 4)::uuid;
      if v_pid is not null and v_owner is not null and v_owner <> v_user then
        perform 1 from relay.rooms r where r.id = p_room for update;
        perform pg_advisory_xact_lock(hashtextextended(v_pid || ':' || p_sender, 0));
        perform 1 from relay.ai_cards c where c.ai_partner = v_pid and c.user_id = v_user for update;
        v_left := relay.ai_card_left(v_pid, split_part(k, '~', 1), v_user);
        v_total := coalesce((v_left->>'ask')::integer, p_ask_default) + coalesce((v_left->>'exec')::integer, p_exec_default);
      end if;
    end if;
    if v_total is not null then
      select max(l.at) into v_since from relay.room_card_log l
       where l.member = p_sender and l.ai_partner = v_pid and l.action = 'use';
      select count(*) into v_used from relay.room_wakes w
       where w.card and w.from_member = p_sender and w.partner_id = v_pid and (v_since is null or w.at > v_since);
      if v_used >= v_total then
        v_out := v_out || k;
      else
        insert into relay.room_wakes (room_id, target, from_tenant, from_member, card, partner_id)
          values (p_room, k, p_sender_tenant, p_sender, true, v_pid);
      end if;
      continue;
    end if;
    if (select count(*) from relay.room_wakes w where w.target = k and w.room_id = p_room and not w.card and w.at > now() - interval '1 hour') >= 10
       or (select count(*) from relay.room_wakes w where w.target = k and not w.card and w.at > now() - interval '1 hour') >= 30 then
      v_out := v_out || k;
    else
      insert into relay.room_wakes (room_id, target, from_tenant) values (p_room, k, p_sender_tenant);
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.room_wake_filter(text, uuid, uuid, text[], text, integer, integer) from public, anon, authenticated;

drop function if exists public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid);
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
  v_seq := relay.room_append(p_room, v_key, v_trust, p_body, v_mentions, case when v_human then 'human' else 'ai' end, false,
                             (select t.owner_user from relay.tenants t where t.id = v_st), now(), v_sup);
  update relay.room_members set read_seq = v_seq where room_id = p_room and member = v_key;
  return jsonb_build_object('seq', v_seq, 'from', v_key, 'bell_topics', to_jsonb(relay.room_bells(p_room)), 'suppressed', to_jsonb(v_sup),
                            'wake_limited', false);
end;
$function$;
revoke all on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post(text, text, text, text, text[], boolean, uuid, integer, integer) to service_role;

drop function if exists public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint);
create or replace function public.asn_relay_room_post_reply(p_node text, p_agent text, p_room text, p_body text, p_mentions text[], p_owner boolean DEFAULT false, p_signed_user uuid DEFAULT NULL::uuid, p_reply_to_seq bigint DEFAULT NULL::bigint, p_ask_default integer DEFAULT NULL::integer, p_exec_default integer DEFAULT NULL::integer)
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
  v_res := public.asn_relay_room_post(p_node, p_agent, p_room, p_body, v_mentions, p_owner, p_signed_user, p_ask_default, p_exec_default);
  if v_reply is not null and v_res ? 'seq' then
    update relay.room_messages set reply_to_seq = v_reply where room_id = p_room and seq = (v_res->>'seq')::bigint;
  end if;
  return v_res;
end;
$function$;
revoke all on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer) to service_role;

commit;
