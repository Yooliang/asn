-- 回復 20261129700000_usage_report_drop_bad_row.sql（#2512）：asn_relay_usage_report 換回上一版（20261024100000_node_usage_hourly.sql）原文。
-- 回復後壞一列又整批回 bad_request（先全部檢查再寫），與改之前相同。沒有改資料表、沒有新增函式，所以沒有別的要還原。
-- Edge 那段不用先換回（資料庫回 bad_request 時 Edge 照舊轉成 400；新 Edge 會先把壞的那一列丟掉，所以平常也送不出壞的）。
begin;

create or replace function public.asn_relay_usage_report(p_node text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r jsonb;
  f text;
  v_hour timestamptz;
  v_n integer := 0;
  v_fields text[] := array['input_tokens','cache_read_tokens','cache_creation_tokens','output_tokens','tasks_ok','tasks_failed','rounds'];
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 48 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 先全部檢查再寫
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce(jsonb_typeof(r), '') <> 'object' or coalesce(jsonb_typeof(r->'hour'), '') <> 'string' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    begin
      v_hour := (r->>'hour')::timestamptz;
    exception when others then
      return jsonb_build_object('error', 'bad_request');
    end;
    if v_hour <> date_trunc('hour', v_hour) or v_hour < timestamptz '2020-01-01' or v_hour > now() + interval '1 hour' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    foreach f in array v_fields loop
      if coalesce(jsonb_typeof(r->f), '') <> 'number' or (r->>f) !~ '^[0-9]{1,15}$' then
        return jsonb_build_object('error', 'bad_request');
      end if;
    end loop;
  end loop;
  for r in select * from jsonb_array_elements(p_rows) loop
    insert into relay.node_usage_hourly as u (node, hour, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens, tasks_ok, tasks_failed, rounds, updated_at)
    values (p_node, (r->>'hour')::timestamptz, (r->>'input_tokens')::bigint, (r->>'cache_read_tokens')::bigint, (r->>'cache_creation_tokens')::bigint,
            (r->>'output_tokens')::bigint, (r->>'tasks_ok')::bigint, (r->>'tasks_failed')::bigint, (r->>'rounds')::bigint, now())
    on conflict (node, hour) do update set
      input_tokens = excluded.input_tokens, cache_read_tokens = excluded.cache_read_tokens, cache_creation_tokens = excluded.cache_creation_tokens,
      output_tokens = excluded.output_tokens, tasks_ok = excluded.tasks_ok, tasks_failed = excluded.tasks_failed, rounds = excluded.rounds, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n);
end;
$function$;
revoke all on function public.asn_relay_usage_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_usage_report(text, jsonb) to service_role;

commit;
