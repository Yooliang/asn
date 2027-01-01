begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_group_create(p_user uuid, p_node text, p_name text, p_ai text[] DEFAULT '{}'::text[], p_id text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_name text := btrim(coalesce(p_name, ''));
  v_id text;
  k text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_t := relay.user_tenant(p_user);
  if v_t is null or char_length(v_name) not between 1 and 60 or relay.group_name_has_break(v_name) or coalesce(array_length(p_ai, 1), 0) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if exists (select 1 from relay.rooms where id = p_id and created_by_user = p_user) then return jsonb_build_object('error', 'id_taken'); end if;
  if relay.group_limit_hit(p_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
  v_id := coalesce(p_id, relay.group_new_id());
  if v_id !~ '^[A-Za-z0-9_-]{1,32}$' then return jsonb_build_object('error', 'bad_request'); end if;
  if exists (select 1 from relay.rooms where id = v_id) then return jsonb_build_object('error', 'id_taken'); end if;
  foreach k in array coalesce(p_ai, array[]::text[]) loop
    if not relay.group_own_window(k, v_t) then return jsonb_build_object('error', 'bad_member', 'member', k); end if;
  end loop;
  insert into relay.rooms (id, name, created_by, tenant_id, created_by_user)
    values (v_id, v_name, '~u:' || p_user::text, v_t, p_user);
  insert into relay.room_pins (room_id) values (v_id);
  perform relay.group_add_human(v_id, p_user, 'owner', 'create', 0);
  foreach k in array coalesce(p_ai, array[]::text[]) loop
    perform relay.group_add_ai(v_id, k, p_user, 'manual', 0);
  end loop;
  return jsonb_build_object('id', v_id, 'name', v_name, 'bell_topics', to_jsonb(relay.room_bells(v_id)));
end;
$function$;

commit;
