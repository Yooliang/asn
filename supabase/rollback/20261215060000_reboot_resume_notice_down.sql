begin;

drop function if exists public.asn_relay_mux_resume_notice(text, integer, integer, text[], text, text[], text[], timestamptz);

create or replace function public.asn_relay_mux_resume_notice(p_node text, p_count integer, p_resumed integer, p_failed text[])
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_names text[];
  v_shown text;
  v_failed_n integer;
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_count is null or p_count < 1 or p_count > 100 or p_resumed is null or p_resumed < 0 or p_resumed > p_count
     or p_failed is null or coalesce(array_length(p_failed, 1), 0) > 100 or p_resumed + coalesce(array_length(p_failed, 1), 0) <> p_count then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select coalesce(array_agg(n order by o), '{}') into v_names from (
    select distinct on (n) n, o from (
      select left(btrim(regexp_replace(coalesce(x, ''), '[[:cntrl:]]', '', 'g')), 40) as n, o
        from unnest(p_failed) with ordinality as t(x, o)
    ) c where n <> '' order by n, o
  ) d;
  v_failed_n := coalesce(array_length(v_names, 1), 0);
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('mux_resume_notice:' || p_node));
    v_shown := array_to_string(v_names[1:8], '、') || case when v_failed_n > 8 then '等共 ' || v_failed_n || ' 位' else '' end;
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node))
      || case
           when p_resumed = p_count
             then '：終端服務中斷，夥伴已全部接回' || E'\n' || '斷了 ' || p_count || ' 位，已接回 ' || p_resumed || ' 位。'
           when p_resumed = 0
             then '：終端服務中斷，夥伴沒有接回' || E'\n' || '斷了 ' || p_count || ' 位，沒有接回'
                  || case when v_failed_n > 0 then '：' || v_shown else '' end
                  || '。請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」手動叫醒它們。'
           else '：終端服務中斷，部分夥伴還沒接回' || E'\n' || '斷了 ' || p_count || ' 位，已接回 ' || p_resumed || ' 位。還沒接回'
                  || case when v_failed_n > 0 then '：' || v_shown else '' end
                  || '。請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」手動叫醒它們。'
         end;
    v_res := public.asn_relay_send_notice(p_node, 'mux_down', v_body, 6, interval '1 hour');
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_mux_resume_notice(text, integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_mux_resume_notice(text, integer, integer, text[]) to service_role;

commit;
