begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_login_alert(p_node text, p_computer text, p_last_at timestamptz, p_email text default null, p_timeouts integer default 0)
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
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('error', 'not_claimed');
  end if;
  v_computer := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if p_last_at is null or p_last_at > now() + interval '10 minutes' or p_last_at < now() - interval '24 hours'
     or (p_email is not null and not public.asn_relay_acct_email_ok(p_email))
     or p_timeouts is null or p_timeouts < 0 or p_timeouts > 999 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('login_alert:' || p_node));
  v_body := v_computer || '：Claude 登入失效' || E'\n'
    || '最後一次錯誤 ' || to_char(p_last_at at time zone 'Asia/Taipei', 'HH24:MI')
    || case when p_email is not null then '，帳號 ' || p_email else '' end || '。'
    || case when p_timeouts > 0 then '這段時間轉交逾時 ' || p_timeouts || ' 次。' else '' end;
  v_res := public.asn_relay_send_notice(p_node, 'login', v_body, 3, interval '1 hour', 'notice.login.failed',
    jsonb_build_object('device', v_computer, 'time', to_char(p_last_at at time zone 'Asia/Taipei', 'HH24:MI'),
        'account', case when p_email is not null then '@notice.login.part_account' else '' end,
        'timeouts', case when p_timeouts > 0 then '@notice.login.part_timeouts' else '' end)
      || case when p_email is not null then jsonb_build_object('email', p_email) else '{}'::jsonb end
      || case when p_timeouts > 0 then jsonb_build_object('timeout_count', p_timeouts) else '{}'::jsonb end);
  if v_res is null then
    return jsonb_build_object('error', 'send_failed');
  end if;
  if v_res ->> 'notify' = 'rate_limited' then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if v_res ? 'error' then
    return v_res;
  end if;
  return coalesce(v_res -> 'send', jsonb_build_object('error', 'send_failed'));
end;
$function$;

create or replace function public.asn_relay_set_inbox_hold(p_node text, p_until timestamptz, p_held integer default 0, p_capped boolean default false, p_kind text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_old timestamptz;
  v_new timestamptz;
  v_owner uuid;
  v_computer text;
  v_dev text;
  v_auth boolean := coalesce(p_kind, '') = 'auth';
  v_body text;
  v_first boolean := false;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select inbox_hold_until, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_old, v_computer
    from relay.nodes where id = p_node and status = 'active' for update;
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_new := case when p_until is null then null else least(greatest(p_until, now()), now() + interval '8 days') end;
  update relay.nodes set inbox_hold_until = v_new where id = p_node;
  if v_new is not null and v_new > now() then
    v_dev := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
    if v_old is null or v_old <= now() - interval '15 minutes' then
      v_first := true;
      if v_auth then
        v_body := v_dev || '：Claude 登入失效' || E'\n' || '收到的信先留著（扣住 ' || least(greatest(coalesce(p_held, 0), 0), 99999)
          || ' 封）。請到「' || v_dev || '」重新登入 Claude，登入好後會自動轉交。';
      else
        v_body := v_dev || '：Claude 額度用完' || E'\n' || '收發室約 ' || to_char(v_new at time zone 'Asia/Taipei', 'HH24:MI')
          || '（台北）重置；扣住 ' || least(greatest(coalesce(p_held, 0), 0), 99999) || ' 封，重置後自動轉交。';
      end if;
    elsif coalesce(p_capped, false) then
      v_body := v_dev || '：扣住的信已達上限' || E'\n'
        || case when v_auth then '超過的先不收（留在伺服器，重新登入後再處理）。' else '超過的先不收（留在伺服器，重置後再處理）。' end;
    end if;
    if v_body is not null then
      select owner_user into v_owner from relay.nodes where id = p_node;
      if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
        perform pg_advisory_xact_lock(hashtext('inbox_hold:' || p_node));
          v_res := public.asn_relay_send_notice(p_node, case when v_auth then 'login' else 'quota' end, v_body, 3, interval '1 hour',
            case when v_auth then 'notice.login.held' else 'notice.quota.out' end || case when v_first then '' else '_full' end,
            jsonb_build_object('device', v_dev)
              || case when v_first then jsonb_build_object('count', least(greatest(coalesce(p_held, 0), 0), 99999)) else '{}'::jsonb end
              || case when v_first and not v_auth then jsonb_build_object('time', to_char(v_new at time zone 'Asia/Taipei', 'HH24:MI')) else '{}'::jsonb end);
          if v_res is null or v_res ? 'error' then
            v_notify := 'failed';
          else
            v_notify := coalesce(v_res ->> 'notify', 'failed');
            v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
          end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;

create or replace FUNCTION public.asn_relay_acct_report(p_node text, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_old jsonb;
  v_sub text;
  v_prev text;
  v_alerts text[] := '{}';
  v_email text;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_ids jsonb := '[]'::jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_reason text;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  select accounts into v_old from relay.asn_accounts where node = p_node for update;
  v_old := coalesce(v_old, '[]'::jsonb);
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok'], true);
    if v_reason is not null then
      if jsonb_array_length(v_dropped) < 20 then
        v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
        v_reasons := v_reasons || jsonb_build_array(v_reason);
      end if;
      continue;
    end if;
    v_sub := null;
    v_prev := null;
    if v_row->>'vendor' = 'claude' then
      select e->>'sub_state' into v_prev from jsonb_array_elements(v_old) e
        where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email') limit 1;
      v_sub := case when v_row->>'sub_state' in ('active', 'lapsed') then v_row->>'sub_state' else (
        select e->>'sub_state' from jsonb_array_elements(v_old) e
          where e->>'vendor' = 'claude' and lower(e->>'email') = lower(v_row->>'email')
            and e->>'sub_state' in ('active', 'lapsed') limit 1) end;
      if v_sub = 'lapsed' and v_prev is distinct from 'lapsed' and not (lower(v_row->>'email') = any(v_alerts)) then
        v_alerts := v_alerts || lower(v_row->>'email');
      end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'vendor', v_row->>'vendor', 'email', v_row->>'email', 'plan', coalesce(v_row->>'plan', ''), 'current', coalesce((v_row->>'current')::boolean, false))
      || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
      || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' and v_row ? 'usable_at' then jsonb_build_object('usable_at', v_row->>'usable_at') else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' and jsonb_typeof(v_row->'quota_fail') = 'string'
                and v_row->>'quota_fail' in ('timeout', 'rate_limited', 'login_expired', 'unavailable')
           then jsonb_build_object('quota_fail', v_row->>'quota_fail')
             || case when jsonb_typeof(v_row->'quota_ok_at') = 'string'
                       and (v_row->>'quota_ok_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
                       and public.asn_relay_acct_iso(v_row->'quota_ok_at') = v_row->>'quota_ok_at'
                  then jsonb_build_object('quota_ok_at', v_row->>'quota_ok_at') else '{}'::jsonb end
           else '{}'::jsonb end
      || case when v_sub is not null then jsonb_build_object('sub_state', v_sub) else '{}'::jsonb end
      || case when v_row->>'vendor' = 'claude' then public.asn_relay_acct_quota(v_row) else '{}'::jsonb end);
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  if jsonb_array_length(v_out) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'mail_ids', '[]'::jsonb, 'bell_topics', '[]'::jsonb) || v_extra;
  end if;
  insert into relay.asn_accounts (node, accounts, updated_at) values (p_node, v_out, now())
    on conflict (node) do update set accounts = excluded.accounts, updated_at = excluded.updated_at;
  if coalesce(array_length(v_alerts, 1), 0) > 0 then
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_computer from relay.nodes where id = p_node;
    v_computer := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
    foreach v_email in array v_alerts loop
      v_body := v_computer || '：Claude 訂閱已失效' || E'\n'
        || '帳號 ' || v_email || ' 的訂閱已失效，這台的 Claude 夥伴會停擺。請到「設備與帳號」切換帳號或續訂。';
      begin
        v_res := public.asn_relay_send_notice(p_node, 'subscription', v_body, 3, interval '1 hour',
          'notice.subscription.lapsed', jsonb_build_object('device', v_computer, 'email', v_email));
        if v_res is not null and not (v_res ? 'error') and v_res ->> 'notify' = 'sent' then
          if v_res -> 'send' ->> 'id' is not null then
            v_ids := v_ids || to_jsonb(v_res -> 'send' ->> 'id');
          end if;
          v_topics := v_topics || case when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics' else '[]'::jsonb end;
        end if;
      exception when others then
        raise warning 'asn_relay_acct_report: 訂閱失效通知寄送失敗（node=%）：%', p_node, sqlerrm;
      end;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_out), 'mail_ids', v_ids, 'bell_topics', v_topics) || v_extra;
end;
$function$;

revoke all on function public.asn_relay_acct_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_report(text, jsonb) to service_role;

commit;
