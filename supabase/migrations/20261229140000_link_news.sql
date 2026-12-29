begin;

create or replace function public.asn_relay_link_news_nodes(p_topics text[] default null, p_from text default null, p_user uuid default null, p_pin boolean default false)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_ids text[];
begin
  if p_topics is not null then
    select array_agg(n.id) into v_ids from relay.nodes n where n.bell_topic = any(p_topics);
  elsif p_user is not null then
    select array_agg(n.id) into v_ids from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where t.owner_user = p_user and n.owner_user = p_user and n.id is distinct from p_from;
  elsif p_from is not null then
    select array_agg(n.id) into v_ids from relay.nodes me join relay.nodes n on n.tenant_id = me.tenant_id
     where me.id = p_from and me.status = 'active' and n.id <> p_from;
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('tenant', g.tenant_id, 'nodes', g.nodes)), '[]'::jsonb)
      from (
        select n.tenant_id, jsonb_agg(n.id order by n.last_seen_at desc nulls last, n.id) as nodes
          from relay.nodes n join relay.tenants t on t.id = n.tenant_id
         where n.id = any(v_ids) and n.status = 'active' and t.status = 'active' and t.features->'link_push' = 'true'::jsonb
           and coalesce(n.kind, '') not in ('cloud', 'headless')
           and (n.kind is distinct from 'web' or exists (
             select 1 from relay.web_sessions s where s.node_id = n.id and public.asn_relay_web_session_valid(s.session_id)
                and (not coalesce(p_pin, false) or relay.web_pin_state(s.user_id, s.opened_at) = '{}'::jsonb)))
         group by n.tenant_id
      ) g);
end;
$function$;
revoke all on function public.asn_relay_link_news_nodes(text[], text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_link_news_nodes(text[], text, uuid, boolean) to service_role;

create or replace function relay.launcher_core(p_launcher jsonb)
 returns jsonb language sql immutable set search_path to ''
as $function$
  select case when jsonb_typeof(p_launcher->'models') = 'array'
    then p_launcher || jsonb_build_object('models', (
      select coalesce(jsonb_agg(case when jsonb_typeof(e) = 'object' then e - 'age_s' else e end order by o), '[]'::jsonb)
        from jsonb_array_elements(p_launcher->'models') with ordinality as t(e, o)))
    else p_launcher end;
$function$;
revoke all on function relay.launcher_core(jsonb) from public, anon, authenticated;

create or replace function public.asn_account_device_prefs(p_user uuid, p_prefs jsonb default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_cur jsonb;
  v_new jsonb;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_rev numeric;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_t from relay.tenants where owner_user = p_user for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_cur := v_t.features -> 'device_prefs';
  if v_cur is not null and jsonb_typeof(v_cur) <> 'object' then
    v_cur := null;
  end if;
  if p_prefs is null or p_prefs = 'null'::jsonb then
    return jsonb_build_object('prefs', v_cur);
  end if;
  if jsonb_typeof(p_prefs) <> 'object'
     or not relay.device_prefs_list_ok(p_prefs -> 'order')
     or not relay.device_prefs_list_ok(p_prefs -> 'shown')
     or not relay.device_prefs_list_ok(p_prefs -> 'removed')
     or jsonb_typeof(p_prefs -> 'rev') is distinct from 'number' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_rev := (p_prefs ->> 'rev')::numeric;
  if v_rev <> trunc(v_rev) or v_rev < 0 or v_rev > 9007199254740991 then
    return jsonb_build_object('error', 'bad_request');
  end if;

  v_new := jsonb_build_object('order', p_prefs -> 'order', 'shown', p_prefs -> 'shown', 'removed', p_prefs -> 'removed', 'rev', v_rev::bigint, 'at', v_now);

  if v_cur is not null then
    if (v_cur -> 'order') = (v_new -> 'order') and (v_cur -> 'shown') = (v_new -> 'shown') and (v_cur -> 'removed') = (v_new -> 'removed') then
      return jsonb_build_object('prefs', v_cur);
    end if;
    if coalesce((v_cur ->> 'rev')::numeric, 0) >= v_rev then
      return jsonb_build_object('prefs', v_cur, 'stale', true);
    end if;
    if v_now - coalesce((v_cur ->> 'at')::bigint, 0) < 2000 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
  end if;

  update relay.tenants set features = coalesce(features, '{}'::jsonb) || jsonb_build_object('device_prefs', v_new) where id = v_t.id;
  return jsonb_build_object('prefs', v_new, 'changed', true);
end;
$function$;
revoke all on function public.asn_account_device_prefs(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_account_device_prefs(uuid, jsonb) to service_role;

create or replace function relay.account_pref_put(p_user uuid, p_key text, p_val jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_cur jsonb;
  v_new jsonb;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_rev numeric;
  v_features jsonb;
  c_max_features constant int := 65536;
begin
  if p_user is null or p_key is null or p_val is null then
    return jsonb_build_object('error', 'bad_request', 'reason', 'missing_arg');
  end if;
  if p_key not in ('chat_pins') then
    return jsonb_build_object('error', 'bad_request', 'reason', 'key_not_allowed');
  end if;
  if jsonb_typeof(p_val) <> 'object' or jsonb_typeof(p_val -> 'rev') is distinct from 'number' then
    return jsonb_build_object('error', 'bad_request', 'reason', 'bad_value');
  end if;
  v_rev := (p_val ->> 'rev')::numeric;
  if v_rev <> trunc(v_rev) or v_rev < 0 or v_rev > 9007199254740991 then
    return jsonb_build_object('error', 'bad_request', 'reason', 'bad_rev');
  end if;
  select * into v_t from relay.tenants where owner_user = p_user for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_cur := v_t.features -> p_key;
  if v_cur is not null and jsonb_typeof(v_cur) <> 'object' then
    v_cur := null;
  end if;
  v_new := (p_val - 'rev' - 'at') || jsonb_build_object('rev', v_rev::bigint, 'at', v_now);

  if v_cur is not null then
    if (v_cur - 'rev' - 'at') = (v_new - 'rev' - 'at') then
      return jsonb_build_object('value', v_cur);
    end if;
    if v_rev <> coalesce((v_cur ->> 'rev')::numeric, 0) + 1 then
      return jsonb_build_object('value', v_cur, 'stale', true);
    end if;
    if v_now - coalesce((v_cur ->> 'at')::bigint, 0) < 2000 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
  elsif v_rev < 1 then
    return jsonb_build_object('error', 'bad_request', 'reason', 'bad_rev');
  end if;
  v_features := coalesce(v_t.features, '{}'::jsonb) || jsonb_build_object(p_key, v_new);
  if octet_length(v_features::text) > c_max_features then
    return jsonb_build_object('error', 'too_large');
  end if;

  update relay.tenants set features = v_features where id = v_t.id;
  return jsonb_build_object('value', v_new, 'changed', true);
end;
$function$;
revoke all on function relay.account_pref_put(uuid, text, jsonb) from public, anon, authenticated;

create or replace function public.asn_account_chat_pins(p_user uuid, p_pins jsonb default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_cur jsonb;
  v_r jsonb;
  v_rev numeric;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_pins is null or p_pins = 'null'::jsonb then
    select t.features -> 'chat_pins' into v_cur from relay.tenants t where t.owner_user = p_user;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    if v_cur is not null and jsonb_typeof(v_cur) <> 'object' then
      v_cur := null;
    end if;
    return jsonb_build_object('pins', v_cur);
  end if;
  if jsonb_typeof(p_pins) <> 'object'
     or not relay.chat_pins_list_ok(p_pins -> 'pins', 50)
     or not relay.chat_pins_list_ok(p_pins -> 'unpinned', 200)
     or jsonb_typeof(p_pins -> 'rev') is distinct from 'number' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_rev := (p_pins ->> 'rev')::numeric;
  if v_rev <> trunc(v_rev) or v_rev < 0 or v_rev > 9007199254740991 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_r := relay.account_pref_put(p_user, 'chat_pins', jsonb_build_object(
    'pins', (select coalesce(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'at', e -> 'at') order by o), '[]'::jsonb) from jsonb_array_elements(p_pins -> 'pins') with ordinality as t(e, o)),
    'unpinned', (select coalesce(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'at', e -> 'at') order by o), '[]'::jsonb) from jsonb_array_elements(p_pins -> 'unpinned') with ordinality as t(e, o)),
    'rev', p_pins -> 'rev'));

  if v_r ? 'error' then
    return v_r;
  end if;
  return jsonb_build_object('pins', v_r -> 'value') || case when v_r ? 'stale' then jsonb_build_object('stale', true) else '{}'::jsonb end
    || case when v_r ? 'changed' then jsonb_build_object('changed', true) else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_account_chat_pins(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_account_chat_pins(uuid, jsonb) to service_role;

create or replace function public.asn_relay_set_launcher(p_node text, p_launcher jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_pi jsonb; v_models jsonb; v_lm jsonb; v_lv jsonb; v_old jsonb; v_new jsonb;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and (can_invite or can_roster)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_launcher is not null and (
       jsonb_typeof(p_launcher) <> 'object'
    or jsonb_typeof(p_launcher->'profiles') is distinct from 'array'
    or jsonb_typeof(p_launcher->'cwd_allow') is distinct from 'array'
    or jsonb_array_length(p_launcher->'profiles') > 20
    or jsonb_array_length(p_launcher->'cwd_allow') > 50
    or octet_length((p_launcher - 'pi_models' - 'models')::text) > 16000
    or exists (select 1 from jsonb_array_elements(p_launcher->'profiles') p
               where jsonb_typeof(p->'id') is distinct from 'string' or char_length(p->>'id') not between 1 and 40
                  or char_length(coalesce(p->>'label', '')) > 60)
    or exists (select 1 from jsonb_array_elements(p_launcher->'cwd_allow') c
               where jsonb_typeof(c) <> 'string' or char_length(c #>> '{}') not between 1 and 260)
  ) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'pi_models') = 'array' then
    select jsonb_agg(jsonb_build_object('provider', e->>'provider', 'model', e->>'model')
        || case when jsonb_typeof(e->'thinking') = 'boolean' then jsonb_build_object('thinking', e->'thinking') else '{}'::jsonb end order by o) into v_pi
      from (
        select e, o from jsonb_array_elements(p_launcher->'pi_models') with ordinality as t(e, o)
        where jsonb_typeof(e) = 'object'
          and jsonb_typeof(e->'provider') = 'string' and jsonb_typeof(e->'model') = 'string'
          and relay.valid_model_id(e->>'provider')
          and relay.valid_model_id(e->>'model')
        order by o limit 200
      ) s;
    if v_pi is not null and octet_length(v_pi::text) > 28000 then
      v_pi := null;
    end if;
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'models') = 'array'
     and octet_length((p_launcher->'models')::text) <= 32000 then
    v_models := relay.sanitize_launcher_models(p_launcher->'models');
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'launch_model') = 'boolean' then
    v_lm := p_launcher->'launch_model';
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'launch_model_vendors') = 'array' then
    select coalesce(jsonb_agg(e order by o), '[]'::jsonb) into v_lv
      from (
        select e, o from jsonb_array_elements(p_launcher->'launch_model_vendors') with ordinality as t(e, o)
        where jsonb_typeof(e) = 'string' and e #>> '{}' ~ '^[a-z]{1,16}$'
        order by o limit 12
      ) s;
  end if;
  v_new := case when p_launcher is null then null else jsonb_build_object(
      'profiles', p_launcher->'profiles', 'cwd_allow', p_launcher->'cwd_allow',
      'max_per_hour', least(greatest(coalesce((p_launcher->>'max_per_hour')::int, 6), 1), 20))
      || case when v_pi is null then '{}'::jsonb else jsonb_build_object('pi_models', v_pi) end
      || case when v_models is null then '{}'::jsonb else jsonb_build_object('models', v_models) end
      || case when v_lm is null then '{}'::jsonb else jsonb_build_object('launch_model', v_lm) end
      || case when v_lv is null then '{}'::jsonb else jsonb_build_object('launch_model_vendors', v_lv) end end;
  select launcher into v_old from relay.nodes where id = p_node for update;
  update relay.nodes set launcher = v_new, launcher_at = now() where id = p_node;
  return jsonb_build_object('ok', true, 'changed', relay.launcher_core(v_old) is distinct from relay.launcher_core(v_new));
end;
$function$;
revoke all on function public.asn_relay_set_launcher(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_launcher(text, jsonb) to service_role;

create or replace function public.asn_relay_group_read(p_node text, p_agent text, p_room text, p_since bigint, p_limit integer, p_owner boolean, p_tail boolean, p_mark boolean, p_signed_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := relay.room_actor_key(p_node, p_agent, p_owner, p_signed_user, p_room);
  v_read bigint;
  v_vis bigint;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_since bigint;
  v_msgs jsonb;
  v_max bigint;
  v_last bigint;
  v_rt uuid;
  v_reader uuid;
  v_mem jsonb;
  v_reads jsonb;
  v_wakes jsonb;
  v_ai boolean;
  v_pid text;
  v_seen bigint;
begin
  if v_key is null then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not relay.room_can(p_room, p_node, v_key) then
    return jsonb_build_object('error', 'not_member');
  end if;
  select r.tenant_id, r.last_seq into v_rt, v_last from relay.rooms r where r.id = p_room;
  v_reader := relay.member_tenant(v_key, v_rt);
  select read_seq, visible_from_seq into v_read, v_vis from relay.room_members where room_id = p_room and member = v_key;
  v_mem := relay.receipt_members(p_room, v_reader, v_rt);
  v_ai := not coalesce(p_owner, false) and v_key <> '~owner' and v_key not like '~u:%';
  if v_ai then
    select coalesce(m.partner_id, relay.room_member_partner(m.member)) into v_pid from relay.room_members m where m.room_id = p_room and m.member = v_key;
  end if;
  v_since := coalesce(p_since, case when p_tail then null else v_read end);
  select coalesce(jsonb_agg(jsonb_build_object(
      'seq', s.seq,
      'from', relay.room_ext_key(p_room, s.from_member, v_reader, v_rt),
      'from_name', relay.room_display_name(p_room, s.from_member),
      'trust', case when s.trust = 'owner' and relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader then 'owner' else 'member' end,
      'from_kind', relay.msg_kind(s.from_kind, s.from_member, s.trust),
      'relation', case
        when s.from_kind = 'system' then 'system'
        when relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader
          then case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'human' then 'mine' else 'mine_ai' end
        else 'other' end,
      'from_owner_name', case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai' then relay.room_owner_name(s.from_member, v_rt) end,
      'from_label', case when relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai'
        then relay.room_display_name(p_room, s.from_member) || '（' || coalesce(relay.room_owner_name(s.from_member, v_rt), '?') || '）'
        else relay.room_display_name(p_room, s.from_member) end,
      'from_display_label', relay.room_display_label(p_room, s.from_member, v_reader, v_rt, relay.msg_kind(s.from_kind, s.from_member, s.trust) = 'ai'),
      'body', s.body,
      'mentions', (select coalesce(jsonb_agg(relay.room_ext_key(p_room, mk.k, v_reader, v_rt) order by mk.i), '[]'::jsonb)
                   from unnest(s.mentions) with ordinality as mk(k, i)),
      'at', s.at,
      'is_seed', s.is_seed,
      'wake_ok', not (v_key = any(s.suppressed)),
      'reply_to', relay.room_quote(p_room, s.reply_to_seq, v_vis, v_reader, v_rt),
      'wake_info', relay.wake_view(p_room, s.wake_info, v_reader, v_rt)
    ) || case when s.from_kind is distinct from 'system' and not s.is_seed
              then relay.receipt_of(v_mem, s.seq, s.from_member, relay.member_tenant(s.from_member, v_rt) is not distinct from v_reader)
              else '{}'::jsonb end
         || case when v_ai and s.from_kind is distinct from 'system' then relay.room_reader_perm(p_room, s.from_member, s.from_perm, p_node) else '{}'::jsonb end
         || case when v_ai and s.from_kind = 'human' then relay.card_request_of(p_room, s.seq, v_key) else '{}'::jsonb end
         || case when v_ai and s.from_member ~ '^~u:[0-9a-f-]{36}$' and v_pid is not null
                   and relay.ai_owner(p_node) is distinct from substr(s.from_member, 4)::uuid
              then (select jsonb_build_object('from_ask_cards', l->'ask', 'from_exec_cards', l->'exec')
                      from relay.ai_card_left(v_pid, p_node, substr(s.from_member, 4)::uuid) l)
              else '{}'::jsonb end
         || case when v_ai and v_pid is not null then relay.card_state(p_room, s.seq, v_pid) else '{}'::jsonb end
      order by s.seq), '[]'::jsonb), max(s.seq)
  into v_msgs, v_max
  from (
    select * from (
      select m.* from relay.room_messages m
      where m.room_id = p_room and m.seq > coalesce(v_vis, 0) and (v_since is null or m.seq > v_since)
      order by case when v_since is null then -m.seq else m.seq end
      limit v_limit
    ) t
  ) s;
  if coalesce(p_mark, p_since is null and not coalesce(p_tail, false)) then
    update relay.room_members set read_seq = greatest(read_seq, v_max), read_by_node = case when v_ai then p_node end
     where room_id = p_room and member = v_key and (read_seq < v_max or (v_ai and read_by_node is distinct from p_node))
     returning read_seq into v_seen;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('seq', m.seq) || relay.receipt_of(v_mem, m.seq, m.from_member, true) order by m.seq), '[]'::jsonb)
    into v_reads
  from relay.room_messages m
  where m.room_id = p_room and m.seq > greatest(coalesce(v_vis, 0), coalesce(v_last, 0) - 40)
    and not m.is_seed and m.from_kind is distinct from 'system'
    and relay.member_tenant(m.from_member, v_rt) is not distinct from v_reader;
  select coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'wake_info', relay.wake_view(p_room, m.wake_info, v_reader, v_rt)) order by m.seq), '[]'::jsonb)
    into v_wakes
  from relay.room_messages m
  where m.room_id = p_room and m.seq > greatest(coalesce(v_vis, 0), coalesce(v_last, 0) - 40)
    and not m.is_seed and m.from_kind is distinct from 'system'
    and m.wake_info is not null and jsonb_typeof(m.wake_info) = 'array';
  return jsonb_build_object('messages', v_msgs, 'last_seq', v_last, 'key', v_key, 'reads', v_reads, 'wakes', v_wakes)
    || case when v_seen is not null and v_key ~ '^~u:[0-9a-f-]{36}$' then jsonb_build_object('seen_seq', v_seen) else '{}'::jsonb end
    || case when v_key ~ '^~u:[0-9a-f-]{36}$'
       then jsonb_build_object('my_cards', coalesce((
              select jsonb_agg(jsonb_build_object('ai', relay.room_ext_key(p_room, a.member, v_reader, v_rt), 'name', relay.room_display_name(p_room, a.member))
                               || relay.ai_card_left(a.pid, split_part(a.member, '~', 1), substr(v_key, 4)::uuid) order by a.n)
                from relay.room_card_ais(p_room, substr(v_key, 4)::uuid) with ordinality as a(member, pid, n)), '[]'::jsonb),
              'my_card_requests', relay.card_requests_for(p_room, substr(v_key, 4)::uuid, v_reader, v_rt))
       else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_group_read(text, text, text, bigint, integer, boolean, boolean, boolean, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_read(text, text, text, bigint, integer, boolean, boolean, boolean, uuid) to service_role;

commit;
