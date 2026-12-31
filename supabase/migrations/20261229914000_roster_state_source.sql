begin;

alter table relay.roster add column if not exists state_source text;

do $roster$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_roster(text, jsonb)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('state_source' in v_def) = 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', 'elevated, declared_partner_id)', 'now', 'elevated, declared_partner_id, state_source)', 'times', 1),
      jsonb_build_object('was', '                then a.v->>''partner_id'' end', 'now', E'                then a.v->>''partner_id'' end,\n           case when a.v->>''state_source'' in (''claude-plugin'', ''claude-session'', ''claude-screen'', ''codex-app-server'', ''codex-screen'', ''grok-screen'', ''pi-registry'', ''pi-screen'', ''acp-worker'', ''muse-heartbeat'') then a.v->>''state_source'' end', 'times', 1)
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * (v_step->>'times')::int then
        raise exception 'asn_relay_roster 的內容和預期不同，state_source 接不上去';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$roster$;

do $list$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_list(uuid, boolean)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('state_source' in v_def) = 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', '''hidden'', r.hidden, ''elevated'', r.elevated,', 'now', '''hidden'', r.hidden, ''elevated'', r.elevated, ''state_source'', r.state_source,', 'times', 2)
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * (v_step->>'times')::int then
        raise exception 'asn_relay_list 的內容和預期不同，state_source 接不上去';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$list$;

commit;
