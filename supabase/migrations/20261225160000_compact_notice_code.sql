begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_compact_notice(p_node text, p_window text, p_count integer, p_kind text, p_reason text, p_pct integer, p_partner_id text default null, p_n integer default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_win text;
  v_dev text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_how text;
  v_name text := p_window;
  v_n text := case when p_n is null then 'N' else least(10, greatest(2, p_n))::text end;
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_partner_id is not null then
    if p_partner_id !~ '^p_[0-9a-f]{20}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_name := relay.partner_name_on(p_node, p_partner_id);
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  v_win := left(btrim(regexp_replace(coalesce(v_name, ''), '[[:cntrl:]]', '', 'g')), 40);
  if v_win = ''
     or p_count is null or p_count < 1 or p_count > 100
     or p_kind is null or p_kind not in ('auto', 'auto_noshow', 'remind_quota', 'remind_unknown', 'remind_off', 'remind_failed', 'remind_failed_retry')
     or (p_pct is not null and (p_pct < 0 or p_pct > 100))
     or (p_kind = 'remind_quota' and (p_reason is null or p_reason not in ('5 小時', '每週')))
     or (p_kind <> 'remind_quota' and p_reason is not null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_dev := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('compact_notice:' || p_node));
    v_how := '到 設定 → 設備 → ' || v_dev || ' → 工作管理員，按「交接」。';
    v_body := v_dev || '：' || v_win || ' 壓縮 ' || p_count || ' 次，'
      || case p_kind when 'auto' then '已自動交接' when 'auto_noshow' then '自動交接未完成' when 'remind_failed_retry' then '自動交接沒成功' else '請交接' end || E'\n'
      || case p_kind
           when 'auto'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度還夠，已經交給新視窗接手。' || E'\n'
                  || '做了這些：查額度' || case when p_pct is not null then '（5 小時剩 ' || p_pct || '%）' else '' end || '、寫交接檔、開新視窗、關掉舊視窗。' || E'\n'
                  || '新視窗的名字還是「' || v_win || '」，壓縮次數從 0 次算起。' || E'\n'
                  || '不想自動交接：設定 → 進階設定 → Claude，取消勾選「壓縮 ' || v_n || ' 次自動交接」。'
           when 'auto_noshow'
             then '「' || v_win || '」自動交接時舊視窗已經關閉，但沒有確認到新視窗出現。' || E'\n'
                  || '請到 ' || v_dev || ' 看一下新視窗有沒有開起來；交接檔已經寫好。'
           when 'remind_quota'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度不夠（' || p_reason || case when p_pct is not null then '剩 ' || p_pct || '%' else '' end || '），沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || '額度恢復後，' || v_how
           when 'remind_unknown'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，讀不到額度，沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || v_how
           when 'remind_off'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次。你在設定裡取消了自動交接，所以只提醒。' || E'\n'
                  || v_how
           when 'remind_failed_retry'
             then '這次自動交接沒成功。之後用量再快滿時，我會再叫它交接一次。' || E'\n'
                  || '想現在就交接：' || v_how
           else
                  '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，這次自動交接沒成功，所以只提醒。' || E'\n'
                  || v_how
         end;
    v_res := public.asn_relay_send_notice(p_node, 'compact', v_body, 6, interval '1 hour',
      'notice.compact.' || p_kind,
      jsonb_build_object('device', v_dev, 'name', v_win, 'count', p_count)
        || case when p_kind in ('auto', 'remind_quota') then jsonb_build_object('left', case when p_pct is null then '' when p_kind = 'auto' then '@notice.compact.part_left_auto' else '@notice.compact.part_left' end)
             || case when p_pct is not null then jsonb_build_object('percent', p_pct) else '{}'::jsonb end else '{}'::jsonb end
        || case when p_kind = 'auto' then jsonb_build_object('times', v_n) else '{}'::jsonb end
        || case when p_kind = 'remind_quota' then jsonb_build_object('window', case when p_reason = '每週' then '@notice.compact.window_week' else '@notice.compact.window_5h' end) else '{}'::jsonb end);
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
