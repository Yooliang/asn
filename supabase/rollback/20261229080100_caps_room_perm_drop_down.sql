begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
  v_strip constant text := E'  p_caps := p_caps - \'room_perm\';\n';
  v_now constant text := '''cloud_presence'', ''dm_sync''';
  v_was constant text := '''cloud_presence'', ''room_perm'', ''dm_sync''';
begin
  if position(v_strip in v_def) > 0 then
    execute replace(replace(v_def, v_strip, ''), v_now, v_was);
  end if;
end
$patch$;

commit;
