begin;

set local lock_timeout = '5s';

do $list$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_list(uuid, boolean)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('''resident''' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', '    )) || case when n.kind = ''cloud'' and n.resident is not null then jsonb_build_object(''resident'', n.resident) else ''{}''::jsonb end order by n.id), ''[]''::jsonb)', 'now', '    )) order by n.id), ''[]''::jsonb)')
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') then
        raise exception 'asn_relay_list 的內容和預期不同，resident 拿不掉';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$list$;

do $caps$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('residency' in v_def) > 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', E'  if (p_caps ->> ''residency'')::int in (1, 2) then\n    update relay.nodes set resident = (p_caps ->> ''residency'')::int = 1\n      where id = p_node and status = ''active'' and kind = ''cloud''\n        and resident is distinct from ((p_caps ->> ''residency'')::int = 1);\n  end if;\n  update relay.nodes set caps = p_caps, caps_at = now()\n', 'now', E'  update relay.nodes set caps = p_caps, caps_at = now()\n'),
      jsonb_build_object('was', '''cloud_presence'', ''dm_sync'', ''residency'')', 'now', '''cloud_presence'', ''dm_sync'')')
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') then
        raise exception '節點能力的內容和預期不同，residency 拿不掉';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$caps$;

update relay.nodes set caps = nullif(caps - 'residency', '{}'::jsonb) where caps ? 'residency';

alter table relay.nodes drop column if exists resident;

commit;
