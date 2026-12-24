begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_group_list(text, boolean, uuid)'::regprocedure), E'\r', '');
  v_add constant text := E' || case when (select relay.dm_rooms_on_node(p_node)) then jsonb_build_object(\'visible_from_seq\', rm.visible_from_seq) else \'{}\'::jsonb end';
begin
  if position(v_add in v_def) > 0 then
    execute replace(v_def, v_add, '');
  end if;
end
$patch$;

commit;
