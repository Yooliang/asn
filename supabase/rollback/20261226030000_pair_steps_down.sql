begin;

set local lock_timeout = '5s';

do $steps$
declare
  r record;
  v_def text;
begin
  for r in
    select * from (values
      ('public.asn_relay_line_push_claim(text, bigint, integer)',
        E' and rr.archived_at is null;\n',
        E' and rr.archived_at is null and rr.kind = ''group'';\n'),
      ('public.asn_relay_set_node_caps(text, jsonb)',
        '''room_perm''',
        '''room_perm'', ''dm_sync'''),
      ('public.asn_relay_ack(text, uuid[])',
        E'  get diagnostics v_n = row_count;\n',
        E'  get diagnostics v_n = row_count;\n  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then\n    v_n := v_n + relay.dm_ack(p_node, null, null, p_ids);\n  end if;\n'),
      ('relay.group_build_upgrade(uuid, text, text, integer, text, text[])',
        E'  if v_n > 0 then\n    for r in\n',
        E'  if v_n > 0 and relay.dm_rooms_on(p_user) then\n    v_copied := relay.pair_seed(v_id, v_src, p_user, p_src_node, p_src_agent, v_n);\n  elsif v_n > 0 then\n    for r in\n')
    ) s(fn, was, now_is)
  loop
    v_def := replace(pg_catalog.pg_get_functiondef(r.fn::regprocedure), E'\r', '');
    if position(r.now_is in v_def) > 0 then
      execute replace(v_def, r.now_is, r.was);
    end if;
  end loop;
end
$steps$;

commit;
