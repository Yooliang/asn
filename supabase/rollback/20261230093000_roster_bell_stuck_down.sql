begin;

do $bell$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_roster(text, jsonb)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('relay.roster_stuck_mark' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', 'jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''''), relay.roster_stuck_mark(r.status, r.detail)) order by r.name)', 'now', 'jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, '''')) order by r.name)'),
      jsonb_build_object('was', 'coalesce(jsonb_agg(jsonb_build_array(r.name, relay.roster_stuck_mark(r.status, r.detail)) order by r.name), ''[]''::jsonb)', 'now', 'coalesce(jsonb_agg(r.name order by r.name), ''[]''::jsonb)')
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * 2 then
        raise exception 'asn_relay_roster 的內容和預期不同，停住的畫面拿不掉';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$bell$;

drop function if exists relay.roster_stuck_mark(text, text);

commit;
