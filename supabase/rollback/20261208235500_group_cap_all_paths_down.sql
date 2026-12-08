-- 回復 20261208235500_group_cap_all_paths.sql（#3077）：兩支函式換回套用前的原文（自動加入與接受邀請又可能超過人數上限）、
-- 收掉的六支函式原樣建回來（asn_ 取自 20261020000200 原文、只換名稱；irori_ 取自改名 migration）並照原授權只給 service_role。
-- asn_ 要先建：irori_ 是 sql 函式，建立時就會檢查被呼叫的函式在不在。資料不動。
begin;

-- public.asn_relay_room_auto_apply(text, jsonb, boolean)
CREATE OR REPLACE FUNCTION public.asn_relay_room_auto_apply(p_node text, p_joins jsonb, p_skip_leave boolean default false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  j jsonb;
  v_last bigint;
  v_key text;
  v_added int := 0;
  v_left int := 0;
  v_keys text[] := array[]::text[];
  v_t uuid;
begin
  select tenant_id into v_t from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_joins is null or jsonb_typeof(p_joins) <> 'array' or jsonb_array_length(p_joins) > 500 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for j in select * from jsonb_array_elements(p_joins) loop
    if jsonb_typeof(j->'room') is distinct from 'string' or jsonb_typeof(j->'name') is distinct from 'string' then
      continue;
    end if;
    if not exists (select 1 from relay.roster where node = p_node and name = j->>'name') then
      continue;
    end if;
    select last_seq into v_last from relay.rooms
      where id = j->>'room' and archived_at is null and tenant_id is not distinct from v_t and exists (
        select 1 from unnest(auto_prefixes) pf where left(j->>'name', char_length(pf)) = pf);
    if not found then
      continue;
    end if;
    v_key := p_node || '~' || (j->>'name');
    v_keys := array_append(v_keys, (j->>'room') || '|' || v_key);
    insert into relay.room_members (room_id, member, role, read_seq, joined_via)
      values (j->>'room', v_key, 'member', v_last, 'auto')
      on conflict (room_id, member) do update set left_at = null, joined_at = now(), read_seq = v_last
      where relay.room_members.left_at is not null and relay.room_members.joined_via = 'auto';
    if found then v_added := v_added + 1; end if;
  end loop;
  if not coalesce(p_skip_leave, false) then
    update relay.room_members m set left_at = now()
      where m.joined_via = 'auto' and m.left_at is null
        and left(m.member, char_length(p_node) + 1) = p_node || '~'
        and not ((m.room_id || '|' || m.member) = any (v_keys));
    get diagnostics v_left = row_count;
  end if;
  return jsonb_build_object('added', v_added, 'left', v_left);
end;
$function$;

-- public.asn_relay_group_invite_accept(uuid, text, text)
create or replace function public.asn_relay_group_invite_accept(p_user uuid, p_node text, p_code_hash text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  i relay.person_invites%rowtype;
  v_room text;
  v_name text;
  v_last bigint;
  c record;
  v_res jsonb;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  if relay.user_tenant(p_user) is null then return jsonb_build_object('error', 'no_account'); end if;
  if (select count(*) from relay.invite_attempts a where a.user_id = p_user and a.at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into i from relay.person_invites where code_hash = p_code_hash for update;
  if not found then
    insert into relay.invite_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_invite');
  end if;
  if i.revoked_at is not null then return jsonb_build_object('error', 'invite_revoked'); end if;
  if i.used_at is not null then return jsonb_build_object('error', 'invite_used'); end if;
  if i.expires_at <= now() then return jsonb_build_object('error', 'invite_expired'); end if;
  if i.created_by_user = p_user then return jsonb_build_object('error', 'own_invite'); end if;
  if relay.group_limit_hit(p_user, false) then return jsonb_build_object('error', 'room_limit'); end if;

  if i.kind = 'room' then
    if not exists (select 1 from relay.rooms r where r.id = i.room_id and r.archived_at is null) then
      return jsonb_build_object('error', 'invalid_invite');
    end if;
    if relay.room_human_member(i.room_id, p_user) is not null then return jsonb_build_object('error', 'already_member'); end if;
    select * into c from relay.group_counts(i.room_id);
    if c.total >= c.cap or c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
    select last_seq into v_last from relay.rooms where id = i.room_id;
    perform relay.group_add_human(i.room_id, p_user, 'member', 'invite', v_last);   -- 一般加入：看不到加入前的訊息
    v_room := i.room_id;
  else
    if relay.group_limit_hit(i.created_by_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
    v_res := relay.group_build_upgrade(i.created_by_user, i.source_node, i.source_agent, i.seed_count, null, null);
    v_room := v_res->>'id';
    perform relay.group_add_human(v_room, p_user, 'member', 'invite', 0);        -- 升級的新群組：從開頭紀錄第 1 則起可見
    select last_seq into v_last from relay.rooms where id = v_room;
    update relay.room_members set read_seq = v_last where room_id = v_room and member = '~u:' || p_user::text;
  end if;
  perform relay.group_system_msg(v_room, '~u:' || p_user::text, relay.room_display_name(v_room, '~u:' || p_user::text) || ' 加入了群組。');
  update relay.person_invites set used_at = now(), used_by_user = p_user, result_room = v_room where id = i.id;
  select name into v_name from relay.rooms where id = v_room;
  return jsonb_build_object('room_id', v_room, 'name', v_name, 'kind', i.kind, 'bell_topics', to_jsonb(relay.room_bells(v_room)));
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_room_create(p_actor text, p_id text, p_name text, p_members text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k text;
  v_name text := btrim(coalesce(p_name, ''));
  v_t uuid;
begin
  if not relay.room_actor_is_owner(p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_t := relay.node_tenant(p_actor);
  if p_id is null or p_id !~ '^[A-Za-z0-9_-]{1,32}$' or char_length(v_name) not between 1 and 60
     or coalesce(array_length(p_members, 1), 0) > 50 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if exists (select 1 from relay.rooms where id = p_id) then
    return jsonb_build_object('error', 'id_taken');
  end if;
  foreach k in array coalesce(p_members, array[]::text[]) loop
    if k <> '~owner' and not relay.room_key_ok(k, v_t) then
      return jsonb_build_object('error', 'bad_member', 'member', k);
    end if;
  end loop;
  insert into relay.rooms (id, name, created_by, tenant_id) values (p_id, v_name, p_actor, v_t);
  insert into relay.room_members (room_id, member, role) values (p_id, '~owner', 'owner');
  insert into relay.room_members (room_id, member, role)
    select distinct p_id, m, 'member' from unnest(coalesce(p_members, array[]::text[])) m where m <> '~owner';
  insert into relay.room_pins (room_id) values (p_id);
  return jsonb_build_object('id', p_id);
exception when unique_violation then
  return jsonb_build_object('error', 'id_taken');
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_room_add(p_actor text, p_room text, p_member text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_last bigint;
begin
  if not relay.room_actor_is_owner(p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select last_seq into v_last from relay.rooms
    where id = p_room and archived_at is null and tenant_id is not distinct from relay.node_tenant(p_actor);
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_member = '~owner' then
    return jsonb_build_object('ok', true);
  end if;
  if not relay.room_key_ok(p_member, relay.node_tenant(p_actor)) then
    return jsonb_build_object('error', 'bad_member');
  end if;
  insert into relay.room_members (room_id, member, role, read_seq) values (p_room, p_member, 'member', v_last)
    on conflict (room_id, member) do update set left_at = null, joined_at = now(), read_seq = v_last, joined_via = 'manual'
    where relay.room_members.left_at is not null;
  return jsonb_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_room_set_prefixes(p_actor text, p_room text, p_prefixes text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k text;
begin
  if not relay.room_actor_is_owner(p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_prefixes is null or coalesce(array_length(p_prefixes, 1), 0) > 10 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  foreach k in array p_prefixes loop
    if k is null or char_length(k) not between 1 and 40 or btrim(k) = '' or position('~' in k) > 0 then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  update relay.rooms set auto_prefixes = (select coalesce(array_agg(distinct x), array[]::text[]) from unnest(p_prefixes) x)
    where id = p_room and archived_at is null and tenant_id is not distinct from relay.node_tenant(p_actor);
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

create or replace function public.irori_relay_room_create(p_actor text, p_id text, p_name text, p_members text[])
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_room_create(p_actor, p_id, p_name, p_members);
$function$;

create or replace function public.irori_relay_room_add(p_actor text, p_room text, p_member text)
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_room_add(p_actor, p_room, p_member);
$function$;

create or replace function public.irori_relay_room_set_prefixes(p_actor text, p_room text, p_prefixes text[])
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select public.asn_relay_room_set_prefixes(p_actor, p_room, p_prefixes);
$function$;

revoke all on function public.asn_relay_room_create(text, text, text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_room_create(text, text, text, text[]) to service_role;
revoke all on function public.asn_relay_room_add(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_room_add(text, text, text) to service_role;
revoke all on function public.asn_relay_room_set_prefixes(text, text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_room_set_prefixes(text, text, text[]) to service_role;
revoke all on function public.irori_relay_room_create(text, text, text, text[]) from public, anon, authenticated;
grant execute on function public.irori_relay_room_create(text, text, text, text[]) to service_role;
revoke all on function public.irori_relay_room_add(text, text, text) from public, anon, authenticated;
grant execute on function public.irori_relay_room_add(text, text, text) to service_role;
revoke all on function public.irori_relay_room_set_prefixes(text, text, text[]) from public, anon, authenticated;
grant execute on function public.irori_relay_room_set_prefixes(text, text, text[]) to service_role;

commit;
