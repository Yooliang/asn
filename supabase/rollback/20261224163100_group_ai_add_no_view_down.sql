begin;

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
  if exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_hk and rm.perm = 'view') then
    return jsonb_build_object('error', 'view_only');
  end if;
  v_t := relay.user_tenant(p_user);
  if p_keys is null or coalesce(array_length(p_keys, 1), 0) not between 1 and 10 then return jsonb_build_object('error', 'bad_request'); end if;
  foreach k in array p_keys loop
    if not relay.group_own_window(k, v_t) then return jsonb_build_object('error', 'bad_member', 'member', k); end if;
  end loop;
  select last_seq into v_last from relay.rooms where id = p_room for update;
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
