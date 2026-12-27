begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.asn_relay_partner_sync(p_node text, p_windows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
begin
  v_out := public.asn_relay_partner_sync_core(p_node, p_windows);
  begin
    if v_out ? 'partners' and exists (select 1 from relay.partner_archives where node = p_node and was_offline) then
      delete from relay.partner_archives a
        where a.node = p_node and a.was_offline
          and exists (select 1 from jsonb_array_elements(v_out->'partners') x
                      where x->>'partner_id' = a.key or 'n:' || p_node || '/' || (x->>'name') = a.key);
    end if;
  exception when others then
    null;
  end;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_partner_sync(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_sync(text, jsonb) to service_role;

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
revoke all on function public.asn_relay_group_ai_add(uuid, text, text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_group_ai_add(uuid, text, text, text[]) to service_role;

drop function if exists relay.room_seats_follow(text[], text[]);
drop function if exists relay.room_seats_replaced(text[], text[]);
drop function if exists relay.partner_cards_move(text, text);

commit;
