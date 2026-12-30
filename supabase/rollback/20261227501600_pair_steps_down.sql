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
        array[E' and rr.archived_at is null;\n'],
        array[E' and rr.archived_at is null and rr.kind = ''group'';\n']),
      ('public.asn_relay_set_node_caps(text, jsonb)',
        array['''room_perm'''],
        array['''room_perm'', ''dm_sync''']),
      ('public.asn_relay_ack(text, uuid[])',
        array[E'  get diagnostics v_n = row_count;\n'],
        array[E'  get diagnostics v_n = row_count;\n  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then\n    v_n := v_n + relay.dm_ack(p_node, null, null, p_ids);\n  end if;\n']),
      ('relay.group_build_upgrade(uuid, text, text, integer, text, text[])',
        array[E'  if v_n > 0 then\n    for r in\n'],
        array[E'  if v_n > 0 and relay.dm_rooms_on(p_user) then\n    v_copied := relay.pair_seed(v_id, v_src, p_user, p_src_node, v_n);\n  elsif v_n > 0 then\n    for r in\n']),
      ('public.asn_relay_group_list(text, boolean, uuid)',
        array[E'\n  where r.archived_at is null\n', ' where r0.archived_at is null and r0.id in ('],
        array[E'\n  where r.kind = ''group'' and r.archived_at is null\n', ' where r0.kind = ''group'' and r0.archived_at is null and r0.id in (']),
      ('public.asn_relay_group_list(text, boolean, uuid)',
        array[E' and rm.left_at is not null\n'],
        array[E' and rm.left_at is not null and r.kind = ''group''\n']),
      ('public.asn_relay_group_list(text, boolean, uuid)',
        array[E'\n      ) x)) end;\n'],
        array[E'\n      ) x)) end\n    || case when p_owner then ''{}''::jsonb else relay.pair_list_part(p_node, v_u) end;\n']),
      ('public.asn_relay_inbox_watch(boolean)',
        array[E' from relay.messages where to_node = r.id and acked_at is null group by to_agent) u\n', E' from relay.messages q where q.to_node = r.id and q.acked_at is null\n                       and (q.to_partner_id is null'],
        array[E' from relay.mail_waiting(r.id) group by to_agent) u\n', E' from relay.mail_waiting(r.id) q\n                     where (q.to_partner_id is null']),
      ('public.asn_relay_inbox_watch(boolean)',
        array[E' (select max(m.acked_at) from relay.messages m\n                   where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent) as last_ack\n'],
        array[E' greatest((select max(m.acked_at) from relay.messages m\n                   where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent), relay.pair_last_ack(r.id, u.to_agent)) as last_ack\n']),
      ('public.asn_relay_inbox_watch(boolean)',
        array[E' and exists (select 1 from relay.messages m\n                              where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent)\n'],
        array[E' and (exists (select 1 from relay.messages m\n                              where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent)\n                   or relay.pair_last_ack(r.id, u.to_agent) is not null)\n']),
      ('public.asn_relay_sent_status(text, uuid[])',
        array[E'        ''replied_at'', (\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n        )\n', E'        ''replied_at'', (\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n            and coalesce(r.kind, '''') not like ''notice:%''\n        )\n'],
        array[E'        ''replied_at'', least((\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n        ), relay.dm_replied(m.id))\n', E'        ''replied_at'', least((\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n            and coalesce(r.kind, '''') not like ''notice:%''\n        ), relay.dm_replied(m.id))\n']),
      ('public.asn_relay_sent_status(text, uuid[])',
        array[E'\n  )\n  from relay.messages m\n'],
        array[E'\n  ) || relay.pair_sent_status(p_node, p_ids)\n  from relay.messages m\n']),
      ('public.asn_relay_sent_status(text, uuid[])',
        array[E' and m.id = any(coalesce(p_ids, array[]::uuid[]));\n'],
        array[E' and m.id = any(coalesce(p_ids, array[]::uuid[]))\n    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id));\n'])
    ) s(fn, was, now_is)
  loop
    v_def := replace(pg_catalog.pg_get_functiondef(r.fn::regprocedure), E'\r', '');
    for i in 1 .. cardinality(r.was) loop
      if position(r.now_is[i] in v_def) > 0 then
        execute replace(v_def, r.now_is[i], r.was[i]);
      end if;
    end loop;
  end loop;
end
$steps$;

commit;
