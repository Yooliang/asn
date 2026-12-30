begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
  v_strip constant text := E'  p_caps := p_caps - \'room_perm\';\n';
  v_loop constant text := E'  for v_k in select jsonb_object_keys(p_caps) loop\n';
  v_was constant text := '''cloud_presence'', ''room_perm'', ''dm_sync''';
  v_now constant text := '''cloud_presence'', ''dm_sync''';
begin
  if position(v_strip in v_def) > 0 then
    return;
  end if;
  if (char_length(v_def) - char_length(replace(v_def, v_loop, ''))) <> char_length(v_loop)
     or (char_length(v_def) - char_length(replace(v_def, v_was, ''))) <> char_length(v_was) then
    raise exception '節點能力的內容和預期不同，room_perm 那一鍵拿不掉';
  end if;
  execute replace(replace(v_def, v_loop, v_strip || v_loop), v_was, v_now);
end
$patch$;

commit;
