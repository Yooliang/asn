begin;

create or replace function relay.group_name_has_break(p_title text)
 returns boolean language sql immutable set search_path to ''
as $function$
  select coalesce(p_title, '') ~'[\u0001-\u001f\u007f-\u009f\u2028\u2029]';
$function$;

revoke all on function relay.group_name_has_break(text) from public, anon, authenticated;

create or replace function public.asn_relay_group_rename(p_user uuid, p_node text, p_room text, p_title text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_hk text;
  v_name text := btrim(coalesce(p_title, ''));
  v_old text;
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_hk := relay.room_human_member(p_room, p_user);
  if v_hk is null then return jsonb_build_object('error', 'not_member'); end if;
  if relay.room_host(p_room) is distinct from p_user then return jsonb_build_object('error', 'not_host'); end if;
  if char_length(v_name) not between 1 and 60 or relay.group_name_has_break(v_name) then return jsonb_build_object('error', 'bad_request'); end if;
  select r.name into v_old from relay.rooms r where r.id = p_room and r.archived_at is null for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if v_old = v_name then return jsonb_build_object('ok', true, 'name', v_name); end if;
  update relay.rooms set name = v_name where id = p_room;
  perform relay.group_system_msg(p_room, v_hk, relay.room_display_name(p_room, v_hk) || ' 把群組名稱改為「' || v_name || '」。');
  return jsonb_build_object('ok', true, 'name', v_name, 'bell_topics', to_jsonb(relay.room_bells(p_room)));
end;
$function$;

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

create or replace function public.asn_relay_group_upgrade(p_user uuid, p_node text, p_src_node text, p_src_agent text, p_seed integer, p_name text, p_extra text[])
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path to ''
AS $function$
declare
  v_t uuid;
  k text;
  v_res jsonb;
  v_title text := btrim(coalesce(p_name, ''));
begin
  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;
  v_t := relay.user_tenant(p_user);
  if v_t is null or p_src_node is null or coalesce(array_length(p_extra, 1), 0) not between 1 and 10
     or char_length(v_title) > 60 or relay.group_name_has_break(v_title) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes n where n.id = p_src_node and n.tenant_id = v_t and n.status = 'active')
     or (coalesce(p_src_agent, '') <> '' and not exists (select 1 from relay.roster r where r.node = p_src_node and r.name = p_src_agent)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  foreach k in array p_extra loop
    if not relay.group_own_window(k, v_t) then return jsonb_build_object('error', 'bad_member', 'member', k); end if;
  end loop;
  if relay.group_limit_hit(p_user, true) then return jsonb_build_object('error', 'room_limit'); end if;
  v_res := relay.group_build_upgrade(p_user, p_src_node, p_src_agent, p_seed, v_title, p_extra);
  return v_res || jsonb_build_object('bell_topics', to_jsonb(relay.room_bells(v_res->>'id')));
end;
$function$;

commit;
