-- #2548：扣信通知分種類。
-- 收發室因「Claude 登入失效」扣信時，電腦端名單回報的 inbox_hold_until 和額度用完長得一樣，後台一律寄「Claude 額度用完」，
-- 擁有者看了以為是額度問題、不會去重新登入。這支多收一個選填的 p_kind：
--   'auth'＝登入失效 → 寄種類 login 的通知，說要到那台電腦重新登入（不寫額度）；
--   'quota'、沒帶、看不懂的值＝照舊寄額度那句（舊版電腦端不帶這個欄位）。
-- 加了參數＝新的簽章，所以先刪舊的四參數版再建新版（留著兩個會讓同名呼叫分不清走哪個）。
-- 部署順序：這支 migration 先，relay Edge Function 後（Edge 只有 auth 時才帶 p_kind，舊資料庫＋新 Edge 的額度路徑不受影響）。
-- 回復檔：supabase/sql/rollback/20261129300000_inbox_hold_kind_down.sql
begin;

drop function if exists public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean);

-- asn_relay_set_inbox_hold(text, timestamptz, integer, boolean, text)（上一版：20261124100000_unnamed_device_label.sql）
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
          v_res := public.asn_relay_send_notice(p_node, case when v_auth then 'login' else 'quota' end, v_body, 3, interval '1 hour');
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
revoke all on function public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean, text) from public, anon, authenticated;
grant execute on function public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean, text) to service_role;

commit;
