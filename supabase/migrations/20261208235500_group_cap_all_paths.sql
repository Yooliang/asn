-- 群組人數上限：其他加入路徑補齊（#3077）。
-- 1. 收掉沒有入口的舊函式（建群組、加成員、設自動加入開頭；asn_ 與 irori_ 舊名各一）：節點動作在後台函式就回 403，
--    後台函式沒有任何地方呼叫它們。room_remove、room_pin_set 不動。
-- 2. asn_relay_room_auto_apply（名單回報時依名稱開頭自動加入）：要新增成員前鎖群組列、數人數，滿了略過不回錯；
--    多個群組照群組代號順序上鎖。底稿：20261129100000_auto_apply_skip_leave.sql。
-- 3. asn_relay_group_invite_accept：加入既有群組時先鎖群組列再數人數。底稿：20261023170200_groups_p1a_actions.sql。
-- 兩支改本體的函式簽章、回傳形狀、錯誤碼、授權都不變。上鎖順序：邀請列 → 群組列；其他加人函式只鎖群組列。
-- 不改表、不動資料。部署順序：只要跑這支；後台函式與用戶端不用跟著發。
-- 回復：supabase/rollback/20261208235500_group_cap_all_paths_down.sql
begin;

drop function if exists public.irori_relay_room_create(text, text, text, text[]);
drop function if exists public.irori_relay_room_add(text, text, text);
drop function if exists public.irori_relay_room_set_prefixes(text, text, text[]);
drop function if exists public.asn_relay_room_create(text, text, text, text[]);
drop function if exists public.asn_relay_room_add(text, text, text);
drop function if exists public.asn_relay_room_set_prefixes(text, text, text[]);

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
  -- 照群組代號順序處理（#3077）：要鎖好幾個群組時，兩台電腦的上鎖順序一致，不會互相卡死
  for j in select e.v from jsonb_array_elements(p_joins) with ordinality as e(v, n) order by e.v->>'room', e.n loop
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
    -- 不用寫入的（已經在群裡，或不是自動加入而離開的）不鎖群組：名單每次回報都會走到這裡
    if exists (select 1 from relay.room_members m where m.room_id = j->>'room' and m.member = v_key
                 and (m.left_at is null or m.joined_via is distinct from 'auto')) then
      continue;
    end if;
    -- 先鎖群組列再數人數（#3077）；滿了略過這一筆、不回錯，其餘照常同步
    select last_seq into v_last from relay.rooms where id = j->>'room' for update;
    if (select c.total >= c.cap from relay.group_counts(j->>'room') c) then
      continue;
    end if;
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
    -- 先鎖住群組那一列到交易結束（#3077）：和帶夥伴、自動加入、別張邀請排隊，後到的算得到先到的已經加了幾位
    select last_seq into v_last from relay.rooms where id = i.room_id and archived_at is null for update;
    if not found then
      return jsonb_build_object('error', 'invalid_invite');
    end if;
    if relay.room_human_member(i.room_id, p_user) is not null then return jsonb_build_object('error', 'already_member'); end if;
    select * into c from relay.group_counts(i.room_id);
    if c.total >= c.cap or c.humans >= 10 then return jsonb_build_object('error', 'member_limit'); end if;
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

commit;
