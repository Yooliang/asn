begin;

set local lock_timeout = '5s';

drop function if exists public.asn_relay_node_read(text, uuid, text, bigint, integer);
drop function if exists relay.node_seats(text, text, uuid);

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('relay.pair_list(text, uuid)'::regprocedure), E'\r', '');
  v_add constant text := E' \'visible_from_seq\', m.visible_from_seq,';
begin
  if position(v_add in v_def) > 0 then
    execute replace(v_def, v_add, '');
  end if;
end
$patch$;

commit;
