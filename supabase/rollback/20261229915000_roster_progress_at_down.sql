begin;

do $roster$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_roster(text, jsonb)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('progress_at' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', 'declared_partner_id, state_source, progress_at)', 'now', 'declared_partner_id, state_source)', 'times', 1),
      jsonb_build_object('was', E'then a.v->>''state_source'' end,\n           case when jsonb_typeof(a.v->''progress_at'') = ''number'' and (a.v->>''progress_at'')::numeric = trunc((a.v->>''progress_at'')::numeric)\n                     and (a.v->>''progress_at'')::numeric between 1 and extract(epoch from now()) * 1000 + 300000\n                then (a.v->>''progress_at'')::bigint end', 'now', 'then a.v->>''state_source'' end', 'times', 1)
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * (v_step->>'times')::int then
        raise exception 'asn_relay_roster 的內容和預期不同，progress_at 拿不掉';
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
  if position('progress_at' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', '''state_source'', r.state_source, ''progress_at'', r.progress_at,', 'now', '''state_source'', r.state_source,', 'times', 2)
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * (v_step->>'times')::int then
        raise exception 'asn_relay_list 的內容和預期不同，progress_at 拿不掉';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$list$;

alter table relay.roster drop column if exists progress_at;

commit;
