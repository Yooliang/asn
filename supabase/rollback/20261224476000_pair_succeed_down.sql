begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_partner_succeed(uuid, text, text, text, text)'::regprocedure), E'\r', '');
  v_add constant text := E'\n  perform relay.pair_reident(\'p:\' || v_n.partner_id, \'p:\' || v_p.partner_id);\n';
begin
  if position(v_add in v_def) > 0 then
    execute replace(v_def, v_add, E'\n');
  end if;
end
$patch$;

commit;
