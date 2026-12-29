begin;

delete from relay.setup_requests where mode = 'login_window';
update relay.nodes set caps = nullif(caps - 'login_window', '{}'::jsonb) where caps ? 'login_window';
alter table relay.setup_requests drop constraint if exists setup_requests_kind_check;
alter table relay.setup_requests add constraint setup_requests_kind_check check (kind in ('claude', 'codex', 'agy', 'grok'));
alter table relay.setup_requests drop constraint if exists setup_requests_mode_check;
alter table relay.setup_requests add constraint setup_requests_mode_check check (mode in ('install', 'relogin', 'relogin_phone'));

do $caps$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
begin
  if position('''login_window''' in v_def) > 0 then
    if char_length(v_def) - char_length(replace(v_def, '''dm_sync'', ''login_window'')', '')) <> char_length('''dm_sync'', ''login_window'')') then
      raise exception 'asn_relay_set_node_caps 的能力鍵清單和預期不同，login_window 拿不掉';
    end if;
    execute replace(v_def, '''dm_sync'', ''login_window'')', '''dm_sync'')');
  end if;
end
$caps$;

do $request$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_setup_request(uuid, text, text, text, text, text, text, text)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('login_window' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', 'p_kind not in (''claude'', ''codex'', ''agy'', ''grok'', ''pi'') then', 'now', 'p_kind not in (''claude'', ''codex'', ''agy'', ''grok'') then', 'times', 1),
      jsonb_build_object('was', 'p_mode not in (''install'', ''relogin'', ''relogin_phone'', ''login_window'') or (p_mode in (''relogin'', ''relogin_phone'') and p_kind <> ''claude'') or (p_mode = ''login_window'') <> (p_kind = ''pi'') then', 'now', 'p_mode not in (''install'', ''relogin'', ''relogin_phone'') or (p_mode in (''relogin'', ''relogin_phone'') and p_kind <> ''claude'') then', 'times', 1),
      jsonb_build_object('was', ' and (p_mode = ''login_window'' or relay.setup_kind_version_ok(version, p_kind))) then', 'now', ' and relay.setup_kind_version_ok(version, p_kind)) then', 'times', 1),
      jsonb_build_object('was', E'  if p_mode = ''login_window'' and not relay.node_cap_fresh(p_node, ''login_window'') then\n    return jsonb_build_object(''error'', ''login_window_unavailable'');\n  end if;\n  if p_mode = ''relogin'' and not exists (', 'now', '  if p_mode = ''relogin'' and not exists (', 'times', 1)
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * (v_step->>'times')::int then
        raise exception 'asn_setup_request 的內容和預期不同，login_window 拿不掉';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$request$;

do $poll$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_setup_poll(text, text)'::regprocedure), E'\r', '');
  v_now text := E'  if not relay.setup_kind_version_ok(p_version, v_r.kind) then\n';
  v_was text := E'  if v_r.mode = ''login_window'' and not relay.node_cap_fresh(p_node, ''login_window'') then\n'
    || E'    update relay.setup_requests set status = ''failed'', detail = ''那台電腦開不了登入視窗，請到那台電腦登入'', updated_at = now(), requester_phone = null where node = p_node;\n'
    || E'    return jsonb_build_object(''requested'', false);\n'
    || E'  end if;\n'
    || E'  if v_r.mode <> ''login_window'' and not relay.setup_kind_version_ok(p_version, v_r.kind) then\n';
begin
  if position('v_r.mode = ''login_window''' in v_def) > 0 then
    if char_length(v_def) - char_length(replace(v_def, v_was, '')) <> char_length(v_was) then
      raise exception 'asn_relay_setup_poll 的內容和預期不同，登入視窗拿不掉';
    end if;
    execute replace(v_def, v_was, v_now);
  end if;
end
$poll$;

commit;
