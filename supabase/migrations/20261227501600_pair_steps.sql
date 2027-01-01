begin;

set local lock_timeout = '5s';

do $steps$
declare
  r record;
  v_def text;
  v_hit integer[];
begin
  for r in
    select * from (values
      ('public.asn_relay_line_push_claim(text, bigint, integer)', 'rr.kind = ''group''', 1,
        array[E' and rr.archived_at is null;\n'],
        array[E' and rr.archived_at is null and rr.kind = ''group'';\n']),
      ('public.asn_relay_set_node_caps(text, jsonb)', '''dm_sync''', 1,
        array['''room_perm'''],
        array['''room_perm'', ''dm_sync''']),
      ('public.asn_relay_ack(text, uuid[])', 'relay.dm_ack(', 1,
        array[E'  get diagnostics v_n = row_count;\n'],
        array[E'  get diagnostics v_n = row_count;\n  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then\n    v_n := v_n + relay.dm_ack(p_node, null, null, p_ids);\n  end if;\n']),
      ('relay.group_build_upgrade(uuid, text, text, integer, text, text[])', 'relay.pair_seed(', 1,
        array[E'  if v_n > 0 then\n    for r in\n'],
        array[E'  if v_n > 0 and relay.dm_rooms_on(p_user) then\n    v_copied := relay.pair_seed(v_id, v_src, p_user, p_src_node, v_n);\n  elsif v_n > 0 then\n    for r in\n']),
      ('public.asn_relay_group_list(text, boolean, uuid)', '.kind = ''group'' and r', 1,
        array[E'\n  where r.archived_at is null\n', ' where r0.archived_at is null and r0.id in ('],
        array[E'\n  where r.kind = ''group'' and r.archived_at is null\n', ' where r0.kind = ''group'' and r0.archived_at is null and r0.id in (']),
      ('public.asn_relay_group_list(text, boolean, uuid)', 'rm.left_at is not null and r.kind = ''group''', 1,
        array[E' and rm.left_at is not null\n'],
        array[E' and rm.left_at is not null and r.kind = ''group''\n']),
      ('public.asn_relay_group_list(text, boolean, uuid)', 'relay.pair_list_part(', 1,
        array[E'\n      ) x)) end;\n'],
        array[E'\n      ) x)) end\n    || case when p_owner then ''{}''::jsonb else relay.pair_list_part(p_node, v_u) end;\n']),
      ('public.asn_relay_inbox_watch(boolean)', 'relay.mail_waiting(', 2,
        array[E' from relay.messages where to_node = r.id and acked_at is null group by to_agent) u\n', E' from relay.messages q where q.to_node = r.id and q.acked_at is null\n                       and (q.to_partner_id is null'],
        array[E' from relay.mail_waiting(r.id) group by to_agent) u\n', E' from relay.mail_waiting(r.id) q\n                     where (q.to_partner_id is null']),
      ('public.asn_relay_inbox_watch(boolean)', ', relay.pair_last_ack(r.id, u.to_agent)) as last_ack', 1,
        array[E' (select max(m.acked_at) from relay.messages m\n                   where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent) as last_ack\n'],
        array[E' greatest((select max(m.acked_at) from relay.messages m\n                   where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent), relay.pair_last_ack(r.id, u.to_agent)) as last_ack\n']),
      ('public.asn_relay_inbox_watch(boolean)', 'relay.pair_last_ack(r.id, u.to_agent) is not null', 1,
        array[E' and exists (select 1 from relay.messages m\n                              where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent)\n'],
        array[E' and (exists (select 1 from relay.messages m\n                              where m.to_node = r.id and m.acked_at > now() - interval ''7 days'' and m.to_agent is not distinct from u.to_agent)\n                   or relay.pair_last_ack(r.id, u.to_agent) is not null)\n']),
      ('public.asn_relay_sent_status(text, uuid[])', 'relay.dm_replied(', 1,
        array[E'        ''replied_at'', (\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n        )\n', E'        ''replied_at'', (\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n            and coalesce(r.kind, '''') not like ''notice:%''\n        )\n'],
        array[E'        ''replied_at'', least((\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n        ), relay.dm_replied(m.id))\n', E'        ''replied_at'', least((\n          select min(r.created_at)\n          from relay.messages r\n          where r.reply_to = m.id\n            and coalesce(r.kind, '''') not like ''notice:%''\n        ), relay.dm_replied(m.id))\n']),
      ('public.asn_relay_sent_status(text, uuid[])', 'relay.pair_sent_status(', 1,
        array[E'\n  )\n  from relay.messages m\n'],
        array[E'\n  ) || relay.pair_sent_status(p_node, p_ids)\n  from relay.messages m\n']),
      ('public.asn_relay_sent_status(text, uuid[])', 'relay.dm_legacy_ids', 1,
        array[E' and m.id = any(coalesce(p_ids, array[]::uuid[]));\n'],
        array[E' and m.id = any(coalesce(p_ids, array[]::uuid[]))\n    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id));\n'])
    ) s(fn, mark, times, was, now_is)
  loop
    v_def := replace(pg_catalog.pg_get_functiondef(r.fn::regprocedure), E'\r', '');
    if position(r.mark in v_def) > 0 then
      continue;
    end if;
    select array_agg(i) into v_hit from generate_subscripts(r.was, 1) i
     where char_length(v_def) - char_length(replace(v_def, r.was[i], '')) = r.times * char_length(r.was[i]);
    if v_hit is null or cardinality(v_hit) <> 1 then
      raise exception '% 的內容和預期不同，兩人對話那一步接不上去', r.fn;
    end if;
    execute replace(v_def, r.was[v_hit[1]], r.now_is[v_hit[1]]);
  end loop;
end
$steps$;

revoke all on function relay.group_build_upgrade(uuid, text, text, integer, text, text[]) from public, anon, authenticated;
grant execute on function relay.group_build_upgrade(uuid, text, text, integer, text, text[]) to service_role;

commit;
