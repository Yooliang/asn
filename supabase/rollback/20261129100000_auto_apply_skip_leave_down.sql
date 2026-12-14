-- 回復 20261129100000_auto_apply_skip_leave.sql（#2501）：asn_relay_room_auto_apply 換回兩個參數的上一版原文（20261020000200 的函式本文，名稱為改名後的 asn_relay_room_auto_apply）。
-- 沒有改資料表，所以沒有別的要還原。
-- 部署順序：先把 Edge 換回舊版（舊版不帶 p_skip_leave），再跑這支；順序反過來的話，新 Edge 會因為函式不認得 p_skip_leave 而這一輪自動入群失敗（只記 log，不影響其他功能）。
begin;

drop function if exists public.asn_relay_room_auto_apply(text, jsonb, boolean);

CREATE OR REPLACE FUNCTION public.asn_relay_room_auto_apply(p_node text, p_joins jsonb)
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
  update relay.room_members m set left_at = now()
    where m.joined_via = 'auto' and m.left_at is null
      and left(m.member, char_length(p_node) + 1) = p_node || '~'
      and not ((m.room_id || '|' || m.member) = any (v_keys));
  get diagnostics v_left = row_count;
  return jsonb_build_object('added', v_added, 'left', v_left);
end;
$function$;

revoke all on function public.asn_relay_room_auto_apply(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_room_auto_apply(text, jsonb) to service_role;

commit;
