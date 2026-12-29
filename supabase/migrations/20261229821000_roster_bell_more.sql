begin;

create or replace function public.asn_relay_asn_presence_set(p_node text, p_window text, p_version text, p_status text, p_psm text, p_foreground boolean default null, p_kind text default null, p_update_state text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_window text := btrim(p_window);
  v_psm text := nullif(btrim(coalesce(p_psm, '')), '');
  v_payload jsonb;
  v_lock_timeout text;
  v_was_online boolean := false;
  v_old_status text;
  v_old_psm text;
  v_old_version text;
  v_old_kind text;
  v_old_update text;
  v_changed boolean;
  v_struct boolean;
  v_bell jsonb := jsonb_build_object('topics', '[]'::jsonb);
  v_out jsonb;
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  select a.status, a.psm, a.version, a.kind, a.update_state, a.updated_at > now() - relay.online_window()
    into v_old_status, v_old_psm, v_old_version, v_old_kind, v_old_update, v_was_online
    from relay.asn_presence a where a.node = p_node and a.window_name = v_window;
  v_was_online := coalesce(v_was_online, false);
  if p_status = 'offline' then
    update relay.asn_presence set version = case when p_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$' then p_version else version end,
      fg_at = null,
      updated_at = least(updated_at, now() - relay.online_window() - interval '1 second')
     where node = p_node and window_name = v_window;
  else
    if p_status is null or p_status not in ('online', 'away', 'busy')
       or p_version is null or p_version !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$'
       or (v_psm is not null and (char_length(v_psm) > 80 or v_psm ~ '[[:cntrl:]]')) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.asn_presence where node = p_node and window_name = v_window) then
      delete from relay.asn_presence where node = p_node and window_name in (
        select window_name from relay.asn_presence
         where node = p_node and updated_at <= now() - relay.online_window()
         order by updated_at asc
         limit greatest((select count(*)::int from relay.asn_presence where node = p_node) - 19, 0));
      if (select count(*) from relay.asn_presence where node = p_node) >= 20 then
        return jsonb_build_object('error', 'too_many');
      end if;
    end if;
    insert into relay.asn_presence (node, window_name, version, status, psm, updated_at, fg_at, kind, update_state)
      values (p_node, v_window, p_version, p_status, v_psm, now(), case when p_foreground is false then null else now() end,
              case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end,
              case when p_update_state in ('current', 'available', 'failed') then p_update_state end)
    on conflict (node, window_name) do update
      set version = excluded.version, status = excluded.status, psm = excluded.psm, updated_at = excluded.updated_at, fg_at = excluded.fg_at,
          kind = excluded.kind, update_state = excluded.update_state;
  end if;
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    if p_status = 'offline' then
      v_payload := jsonb_build_object('window_name', v_window, 'status', 'offline');
    else
      v_payload := jsonb_build_object('window_name', v_window, 'version', p_version, 'status', p_status);
      if v_psm is not null then
        v_payload := v_payload || jsonb_build_object('psm', v_psm);
      end if;
      if p_foreground is not null then
        v_payload := v_payload || jsonb_build_object('foreground', p_foreground);
      end if;
    end if;
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'presence', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = excluded.payload, hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'presence 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  if p_status = 'offline' then
    v_struct := v_was_online;
    v_changed := v_was_online;
  else
    v_changed := not v_was_online or v_old_version is distinct from p_version
      or v_old_status is distinct from p_status or v_old_psm is distinct from v_psm
      or v_old_kind is distinct from (case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end)
      or v_old_update is distinct from (case when p_update_state in ('current', 'available', 'failed') then p_update_state end);
    v_struct := v_changed;
  end if;
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    v_bell := relay.roster_bell(p_node, v_changed, v_struct);
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'presence 名單鈴失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  v_out := jsonb_build_object('ok', true, 'bell_topics', coalesce(v_bell->'topics', '[]'::jsonb));
  if v_changed and v_bell ? 'due_ms' then
    v_out := v_out || jsonb_build_object('bell_due_ms', v_bell->'due_ms');
  end if;
  return v_out || relay.dm_state(p_node);
end;
$function$;

revoke all on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean, text, text) to service_role;

create or replace function public.asn_relay_roster_ring(p_node text, p_structural boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_bell jsonb;
  v_out jsonb;
  v_lock_timeout text;
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_lock_timeout := current_setting('lock_timeout');
  perform set_config('lock_timeout', '1s', true);
  v_bell := relay.roster_bell(p_node, true, coalesce(p_structural, true));
  perform set_config('lock_timeout', v_lock_timeout, true);
  v_out := jsonb_build_object('bell_topics', coalesce(v_bell->'topics', '[]'::jsonb));
  if v_bell ? 'due_ms' then
    v_out := v_out || jsonb_build_object('bell_due_ms', v_bell->'due_ms');
  end if;
  return v_out;
end;
$function$;

revoke all on function public.asn_relay_roster_ring(text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_roster_ring(text, boolean) to service_role;

commit;
