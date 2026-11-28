-- #2501：asn_relay_room_auto_apply 多一個參數 p_skip_leave boolean default false（放在參數列最後）。
-- true：自動加入照常做，只跳過「原本自動加入、現在視窗已經不在」標成離開的那一段（成員資格與已讀位置都不動）。
-- 不帶或 false：行為與上一版（20261020000200 原文，後來只改過函式名稱）逐字相同。
--
-- 簽名處理：函式多一個參數就是新簽名，create or replace 會變成「兩個同名的函式並存」，
-- 用兩個參數呼叫時會有歧義。所以先 drop 舊的兩參數簽名，只留一支帶預設值的三參數版：
--   舊 Edge 用 { p_node, p_joins } 具名呼叫 → 補上預設 false → 行為不變（部署空檔安全）。
--   irori_relay_room_auto_apply（相容轉呼叫）是 sql 函式、本文執行時才解析，照樣以兩個參數呼叫新函式，不用重建。
-- 授權（security definer、search_path、只給 service_role）與上一版相同；drop 會連授權一起掉，所以在最後重新設定。
-- 部署順序：先跑這支 migration，再部署 Edge（新 Edge 會帶 p_skip_leave，舊的兩參數函式不認得它）。
begin;

drop function if exists public.asn_relay_room_auto_apply(text, jsonb);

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

revoke all on function public.asn_relay_room_auto_apply(text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_room_auto_apply(text, jsonb, boolean) to service_role;

commit;
