begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_mux_down_notice(p_node text, p_count integer, p_resumed boolean)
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
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_count is null or p_count < 0 or p_count > 100 or p_resumed is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('mux_down_notice:' || p_node));
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node))
      || case when p_count = 0
           then '：這台的終端服務停了' || E'\n' || 'ASN 沒有看到夥伴開在裡面。如果有夥伴是開在終端服務裡的，請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」重新叫醒它們。'
         when p_resumed
           then '：終端服務中斷了' || E'\n' || p_count || ' 位夥伴受影響，ASN 正在自動接回。'
           else '：終端服務短時間內又中斷了' || E'\n' || p_count || ' 位夥伴受影響。這次沒有自動接回，請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」看一下。'
         end;
    v_res := public.asn_relay_send_notice(p_node, 'mux_down', v_body, 6, interval '1 hour',
      'notice.mux_down.' || case when p_count = 0 then 'stopped' when p_resumed then 'resuming' else 'again' end,
      jsonb_build_object('device', coalesce(nullif(v_computer, ''), relay.device_label(p_node))) || case when p_count = 0 then '{}'::jsonb else jsonb_build_object('count', p_count) end);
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

create or replace function public.asn_relay_mux_resume_notice(p_node text, p_count integer, p_resumed integer, p_failed text[], p_cause text default null, p_resumed_names text[] default null, p_reasons text[] default null, p_at timestamptz default null, p_renamed text[] default null)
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
  v_ok_names text[] := '{}';
  v_ok_n integer;
  v_ok_shown text;
  v_why text;
  v_when timestamptz;
  v_label text;
  v_renamed text[] := '{}';
  v_renamed_n integer;
  v_renamed_line text := '';
  v_code text;
  v_params jsonb;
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
  if p_renamed is not null and coalesce(array_length(p_renamed, 1), 0) <= 100 then
    select coalesce(array_agg(n order by o), '{}') into v_renamed from (
      select distinct on (n) n, o from (
        select left(btrim(regexp_replace(coalesce(x, ''), '[[:cntrl:]]', '', 'g')), 40) as n, o
          from unnest(p_renamed) with ordinality as t(x, o)
      ) c where n <> '' order by n, o
    ) d;
  end if;
  v_renamed_n := coalesce(array_length(v_renamed, 1), 0);
  if v_renamed_n > 0 then
    v_renamed_line := E'\n' || '其中 ' || v_renamed_n || ' 位的名字原本不合 ASN 的命名規則，接回時已改回「'
      || array_to_string(v_renamed[1:10], '」、「') || '」'
      || case when v_renamed_n > 10 then '，還有 ' || (v_renamed_n - 10) || ' 位' else '' end
      || '。要換名字，請到那個視窗改名：名字只能用英數、連字號、中文，1～60 字，不能以連字號開頭。';
  end if;
  v_label := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('mux_resume_notice:' || p_node));
    v_shown := array_to_string(v_names[1:8], '、') || case when v_failed_n > 8 then '等共 ' || v_failed_n || ' 位' else '' end;
    if p_cause = 'reboot' then
      if p_resumed_names is not null and coalesce(array_length(p_resumed_names, 1), 0) = p_resumed and p_resumed > 0 then
        select coalesce(array_agg(n order by o), '{}') into v_ok_names from (
          select distinct on (n) n, o from (
            select left(btrim(regexp_replace(coalesce(x, ''), '[[:cntrl:]]', '', 'g')), 40) as n, o
              from unnest(p_resumed_names) with ordinality as t(x, o)
          ) c where n <> '' order by n, o
        ) d;
      end if;
      v_ok_n := coalesce(array_length(v_ok_names, 1), 0);
      v_ok_shown := array_to_string(v_ok_names[1:8], '、') || case when v_ok_n > 8 then '等共 ' || v_ok_n || ' 位' else '' end;
      select string_agg(w, '、' order by o) into v_why from (
        select case r when 'login' then '還沒登入' when 'memory' then '記憶體不足' when 'launch' then '開不起來' end as w, min(o) as o
          from unnest(coalesce(p_reasons, '{}')) with ordinality as t(r, o)
         where r in ('login', 'memory', 'launch') group by r
      ) q;
      v_when := case when p_at is null or p_at > now() + interval '10 minutes' or p_at < now() - interval '24 hours' then now() else p_at end;
      v_body := v_label || '重開機了，' || p_resumed || ' 位夥伴已接回'
        || case when p_count > p_resumed then '，' || (p_count - p_resumed) || ' 位沒有' || case when v_failed_n > 0 then '：' || v_shown else '' end else '' end
        || case when p_count > p_resumed then E'\n' || '原因：' || coalesce(v_why, '開不起來') || '。請到「' || v_label || '」手動叫醒它們。' else '' end
        || case when v_ok_n > 0 then E'\n' || '已接回：' || v_ok_shown else '' end
        || v_renamed_line
        || E'\n' || '完成時間：' || to_char(v_when at time zone 'Asia/Taipei', 'HH24:MI');
    else
      v_body := v_label
        || case
             when p_resumed = p_count
               then '：終端服務中斷，夥伴已全部接回' || E'\n' || '斷了 ' || p_count || ' 位，已接回 ' || p_resumed || ' 位。'
             when p_resumed = 0
               then '：終端服務中斷，夥伴沒有接回' || E'\n' || '斷了 ' || p_count || ' 位，沒有接回'
                    || case when v_failed_n > 0 then '：' || v_shown else '' end
                    || '。請到「' || v_label || '」手動叫醒它們。'
             else '：終端服務中斷，部分夥伴還沒接回' || E'\n' || '斷了 ' || p_count || ' 位，已接回 ' || p_resumed || ' 位。還沒接回'
                    || case when v_failed_n > 0 then '：' || v_shown else '' end
                    || '。請到「' || v_label || '」手動叫醒它們。'
           end
        || v_renamed_line;
    end if;
    v_params := jsonb_build_object('device', v_label, 'resumed', p_resumed, 'renamed', case when v_renamed_n > 10 then '@notice.mux_down.part_renamed_more' when v_renamed_n > 0 then '@notice.mux_down.part_renamed' else '' end)
      || case when v_renamed_n > 0 then jsonb_build_object('renamed_count', v_renamed_n, 'renamed_quoted', array_to_string(v_renamed[1:10], E'\n')) else '{}'::jsonb end
      || case when v_renamed_n > 10 then jsonb_build_object('renamed_rest', v_renamed_n - 10) else '{}'::jsonb end
      || case when p_count = p_resumed then '{}'::jsonb else
           jsonb_build_object('failed', case when v_failed_n > 8 then '@notice.mux_down.part_failed_more' when v_failed_n > 0 then '@notice.mux_down.part_failed' else '' end)
           || case when v_failed_n > 0 then jsonb_build_object('failed_list', array_to_string(v_names[1:8], E'\n')) else '{}'::jsonb end
           || case when v_failed_n > 8 then jsonb_build_object('failed_count', v_failed_n) else '{}'::jsonb end
         end;
    if p_cause = 'reboot' then
      v_code := 'notice.mux_down.reboot';
      v_params := v_params || jsonb_build_object('time', to_char(v_when at time zone 'Asia/Taipei', 'HH24:MI'),
          'missed', case when p_count > p_resumed then '@notice.mux_down.part_missed' else '' end,
          'reason', case when p_count > p_resumed then '@notice.mux_down.part_reason' else '' end,
          'back', case when v_ok_n > 8 then '@notice.mux_down.part_back_more' when v_ok_n > 0 then '@notice.mux_down.part_back' else '' end)
        || case when p_count > p_resumed then jsonb_build_object('missed_count', p_count - p_resumed, 'why_list', coalesce((
             select string_agg('@notice.mux_down.why_' || q.r, E'\n' order by q.o) from (
               select t.r, min(t.o) as o from unnest(coalesce(p_reasons, '{}')) with ordinality as t(r, o)
                where t.r in ('login', 'memory', 'launch') group by t.r) q), '@notice.mux_down.why_launch')) else '{}'::jsonb end
        || case when v_ok_n > 0 then jsonb_build_object('back_list', array_to_string(v_ok_names[1:8], E'\n')) else '{}'::jsonb end
        || case when v_ok_n > 8 then jsonb_build_object('back_count', v_ok_n) else '{}'::jsonb end;
    else
      v_code := 'notice.mux_down.' || case when p_resumed = p_count then 'resumed_all' when p_resumed = 0 then 'resumed_none' else 'resumed_some' end;
      v_params := v_params || jsonb_build_object('count', p_count);
      if p_resumed = 0 then
        v_params := v_params - 'resumed';
      end if;
    end if;
    v_res := public.asn_relay_send_notice(p_node, 'mux_down', v_body, 6, interval '1 hour', v_code, v_params);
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

create or replace function public.asn_relay_mux_blind_notice(p_node text)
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
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：ASN 看不到終端服務的狀態' || E'\n'
      || '已經約 5 分鐘看不到，這段期間夥伴的窗格出事時不會自動接回。請重開 ASN；重開後還是這樣，請回報。';
    v_res := public.asn_relay_send_notice(p_node, 'mux_blind', v_body, 1, interval '24 hours', 'notice.mux_blind.lost', jsonb_build_object('device', coalesce(nullif(v_computer, ''), relay.device_label(p_node))));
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

commit;
