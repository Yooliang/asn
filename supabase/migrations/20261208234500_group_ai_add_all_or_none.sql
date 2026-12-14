-- 帶夥伴進群組：人數超過上限時整批都不寫入（#3073）。
-- 背景：asn_relay_group_ai_add 在寫入迴圈裡邊加邊數，加到上限才回 member_limit。函式是正常返回、不會回滾，
--   前面幾位已經加入、也寫了系統訊息，呼叫端卻收到失敗，bell_topics 沒回（沒敲門鈴）。
-- 做法：寫入之前先算「這一批還不在群裡的有幾位」（重複的鍵算一次、已經在群裡的不占名額、離開過的要算），
--   目前人數加上它超過上限就回 member_limit，什麼都不寫。算之前先鎖住群組那一列（for update），同時兩次加人不會一起算過關。
--   其餘（本人與成員檢查、bad_member、回傳欄位、錯誤碼、授權）不變。
-- 底稿：20261023170200_groups_p1a_actions.sql 的定義（之後沒有別的 migration 覆寫過這支）。
-- 部署順序：只換這一支函式本體，簽章與回傳形狀不變；舊版後台函式與舊版用戶端照用。
-- 回復：supabase/rollback/20261208234500_group_ai_add_all_or_none_down.sql（換回上一版本體；沒有資料要還原）
begin;

-- public.asn_relay_group_ai_add(uuid, text, text, text[])（原定義：20261023170200_groups_p1a_actions.sql）
create or replace function public.asn_relay_group_ai_add(p_user uuid, p_node text, p_room text, p_keys text[])
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_t uuid;
  v_hk text;
  k text;
  v_last bigint;
  v_n integer := 0;
  v_new integer;
  c record;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  v_t := relay.user_tenant(p_user);
  if p_keys is null or coalesce(array_length(p_keys, 1), 0) not between 1 and 10 then return jsonb_build_object('error', 'bad_request'); end if;
  foreach k in array p_keys loop
    if not relay.group_own_window(k, v_t) then return jsonb_build_object('error', 'bad_member', 'member', k); end if;
  end loop;
  -- 鎖住這個群組那一列到交易結束：同時兩次加人排隊進來，後到的算得到先到的已經加了幾位
  select last_seq into v_last from relay.rooms where id = p_room for update;
  -- 寫入之前先算好夠不夠：只算還不在群裡的、同一個鍵只算一次；放不下整批都不寫
  select count(distinct u.key) into v_new from unnest(p_keys) as u(key) where not relay.room_is_member(p_room, u.key);
  select * into c from relay.group_counts(p_room);
  if v_new > 0 and c.total + v_new > c.cap then return jsonb_build_object('error', 'member_limit'); end if;
  foreach k in array p_keys loop
    if relay.room_is_member(p_room, k) then continue; end if;
    perform relay.group_add_ai(p_room, k, p_user, 'manual', v_last);
    perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 把夥伴 ' || relay.room_display_name(p_room, k) || ' 帶進了群組。');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('added', v_n, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

commit;
