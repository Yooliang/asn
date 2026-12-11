-- 帳號頁加 muse 廠商與每週額度窗（#3381，雲端 Muse engine=muse 的帳號／額度回報）。
--
-- 這支做的事（只加 muse，其餘逐字照舊）：
--  1. relay.asn_user_accounts 廠牌檢查加 muse。
--  2. asn_relay_acct_windows_clean：收 muse，只收 weekly（跟 Grok 一樣）；本體與 20261120120000 版逐字相同，只改上面兩處。
--  3. asn_relay_acct_roster_report：可收廠牌加 muse；本體與 20261129400000 版逐字相同，只改 row_reason 那一行的廠牌清單。
--     舊的 asn_relay_acct_report（寫 relay.asn_accounts）不動：它只收 claude／codex／grok，Edge 的 LEGACY_VENDORS 也把 muse 排除在外，muse 只進帳號列表。
--  4. muse 的 email 不是信箱：Muse 沒有廠商登入帳號；客戶端送合成識別 `muse@<節點代號>.asn.local`
--    （例如 muse@nc47a65bc.asn.local）：格式過 email 檢查、.asn.local 不是公開網域、內嵌節點代號；
--     acct_switch 只支援 claude／grok，這個識別永遠不會被拿去切換或寄信。空 email 不可行：account 是 text not null、
--     又是 (user_id, vendor, account) 主鍵的一部分，改空值要動整條寫入路徑與畫面。
--  5. Edge（supabase/functions/_shared/account_switch.ts 的 REPORT_VENDORS／VENDOR_WINDOWS、quota_read.ts 的 LABELS）
--     與畫面（tabs.mjs、account-roster.mjs）同步加 muse；部署順序：本 migration → Edge → 電腦端／雲端代理。
-- 回復：supabase/rollback/20261211080000_acct_muse_down.sql（廠牌檢查拿掉 muse、兩支函式換回上一版本體）。
begin;

alter table relay.asn_user_accounts drop constraint if exists asn_user_accounts_vendor_check;
alter table relay.asn_user_accounts add constraint asn_user_accounts_vendor_check check (vendor in ('claude', 'codex', 'grok', 'gemini', 'minimax', 'muse'));

create or replace function public.asn_relay_acct_windows_clean(p_vendor text, p_windows jsonb, p_node text, p_now timestamptz)
 returns jsonb
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v_w jsonb;
  v_name text;
  v_read text;
  v_reset text;
  v_out jsonb := '[]'::jsonb;
begin
  if p_vendor not in ('claude', 'codex', 'gemini', 'grok', 'minimax', 'muse') or jsonb_typeof(p_windows) is distinct from 'array' then
    return '[]'::jsonb;
  end if;
  for v_w in select e from jsonb_array_elements(p_windows) with ordinality t(e, i) order by i limit 16 loop
    exit when jsonb_array_length(v_out) >= 4;
    continue when jsonb_typeof(v_w) <> 'object' or jsonb_typeof(v_w->'name') is distinct from 'string';
    v_name := v_w->>'name';
    continue when v_name !~ '^(five_hour|weekly|w[0-9]{1,6})$';
    -- Gemini 只收 five_hour、weekly（電腦端只對應 gemini-5h、gemini-weekly 兩桶，#1515）
    continue when p_vendor = 'gemini' and v_name not in ('five_hour', 'weekly');
    -- MiniMax 只有 5 小時與每週、Grok、Muse 只有每週
    continue when p_vendor = 'minimax' and v_name not in ('five_hour', 'weekly');
    continue when p_vendor = 'grok' and v_name <> 'weekly';
    -- Muse 只有每週（#3381，跟 Grok 一樣）
    continue when p_vendor = 'muse' and v_name <> 'weekly';
    v_name := case v_name when 'w300' then 'five_hour' when 'w10080' then 'weekly' else v_name end;
    continue when jsonb_typeof(v_w->'left_pct') is distinct from 'number';
    continue when (v_w->>'left_pct')::numeric not between 0 and 100;
    v_read := public.asn_relay_acct_iso(v_w->'read_at');
    -- 只丟掉沒有讀取時間的；讀取時間比後台現在還晚（電腦時鐘走快）的，改記成現在，不讓它一直贏過之後正常的讀數
    continue when v_read is null;
    v_read := to_char(least(v_read::timestamptz, p_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    v_reset := null;
    if v_w ? 'resets_at' and jsonb_typeof(v_w->'resets_at') <> 'null' then
      v_reset := public.asn_relay_acct_iso(v_w->'resets_at');
      continue when v_reset is null;
    end if;
    continue when exists (select 1 from jsonb_array_elements(v_out) o where o->>'name' = v_name);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'name', v_name, 'left_pct', round((v_w->>'left_pct')::numeric)::int, 'resets_at', v_reset, 'read_at', v_read, 'read_node', p_node));
  end loop;
  return v_out;
end;
$function$;

create or replace function public.asn_relay_acct_roster_report(p_node text, p_accounts jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_user uuid;
  v_now timestamptz := now();
  v_row jsonb;
  v_vendor text;
  v_email text;
  v_plan text;
  v_new jsonb;
  v_merged jsonb;
  v_w jsonb;
  v_o jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_count int := 0;
  v_gemini text[] := '{}';
  v_reason text;
  v_kept jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
begin
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array' or jsonb_array_length(p_accounts) > 20 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_user from relay.nodes where id = p_node and status = 'active';
  if v_user is null or not public.asn_user_owns_node(v_user, p_node) then
    return jsonb_build_object('error', 'not_claimed');
  end if;
  -- #2510：先逐列檢查（規則在 asn_relay_acct_row_reason，跟舊的 asn_relay_acct_report 同一套），不合規的那一列只丟那一列，其餘照收
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by i loop
    v_reason := public.asn_relay_acct_row_reason(v_row, array['claude', 'codex', 'grok', 'gemini', 'minimax', 'muse'], false);
    if v_reason is null then
      v_kept := v_kept || jsonb_build_array(v_row);
    elsif jsonb_array_length(v_dropped) < 20 then
      v_dropped := v_dropped || jsonb_build_array(public.asn_relay_acct_row_ident(v_row));
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  if jsonb_array_length(v_dropped) > 0 then
    v_extra := jsonb_build_object('dropped', v_dropped, 'dropped_reasons', v_reasons);
  end if;
  -- 回報不是空的、但一列都沒收下：什麼都不寫（下面「這次回報沒有的 gemini 帳號」那段也不跑，免得把這台的格子全拿掉）
  if jsonb_array_length(v_kept) = 0 and jsonb_array_length(p_accounts) > 0 then
    return jsonb_build_object('ok', true, 'count', 0, 'skipped', '[]'::jsonb) || v_extra;
  end if;
  p_accounts := v_kept;
  -- 依 (vendor, email) 的順序逐筆鎖，兩台電腦以相反順序回報同兩個帳號時不會互等成死結（#524 審查）
  for v_row in select e from jsonb_array_elements(p_accounts) with ordinality t(e, i) order by e->>'vendor', lower(e->>'email'), i loop
    v_vendor := v_row->>'vendor';
    v_email := v_row->>'email';
    v_plan := btrim(coalesce(v_row->>'plan', ''));
    v_new := case
      when v_row ? 'windows' then public.asn_relay_acct_windows_clean(v_vendor, v_row->'windows', p_node, v_now)
      else '[]'::jsonb end;
    -- 沒帶 windows、或帶了但清完一窗都不剩：Claude 退回舊四欄（#524 審查）
    if v_vendor = 'claude' and v_new = '[]'::jsonb then
      v_new := public.asn_relay_acct_legacy_windows(v_row, p_node);
      -- 舊四欄轉來的讀取時間也照 windows 的規則：比後台現在還晚的記成現在（不丟），免得之後正常的讀數被它擋掉
      select coalesce(jsonb_agg(jsonb_set(e, '{read_at}', to_jsonb(to_char(least((e->>'read_at')::timestamptz, v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) order by i), '[]'::jsonb)
        into v_new from jsonb_array_elements(v_new) with ordinality t(e, i);
    end if;
    insert into relay.asn_user_accounts (user_id, vendor, account, plan, seen_node)
      values (v_user, v_vendor, v_email, v_plan, p_node)
      on conflict (user_id, vendor, account) do nothing;
    select windows into v_merged from relay.asn_user_accounts
      where user_id = v_user and vendor = v_vendor and account = v_email for update;
    -- 每個窗各取讀取時間最新的那筆：進來的比存著的舊就不蓋（回原因代碼 older_read），同一秒以進來的為準。
    -- 不看重置時間、不看是哪一台送的；舊版用戶端的舊欄位（legacy_windows）走同一條路，所以蓋不掉較新的讀數。
    for v_w in select e from jsonb_array_elements(v_new) with ordinality t(e, i) order by i loop
      select e into v_o from jsonb_array_elements(v_merged) e where e->>'name' = v_w->>'name' limit 1;
      if v_o is null then
        v_merged := v_merged || jsonb_build_array(v_w);
      elsif (v_w->>'read_at') < coalesce(public.asn_relay_acct_iso(v_o->'read_at'), '') then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('vendor', v_vendor, 'window', v_w->>'name', 'reason', 'older_read'));
      else
        select jsonb_agg(case when e->>'name' = v_w->>'name' then v_w else e end order by i) into v_merged
          from jsonb_array_elements(v_merged) with ordinality t(e, i);
      end if;
    end loop;
    -- 新版用戶端（列裡有 windows、沒有任何舊四欄鍵）每次回報就是這個帳號現在有的窗：這次沒帶的窗從後台拿掉
    -- （例如方案拿掉 5 小時限制後不再有 five_hour）。上面「較舊不蓋較新」照舊：這次有帶的窗，被擋時維持存著的。
    -- windows 是空的（這次讀不到）不算「都沒有了」，不動。舊版用戶端（列裡有舊四欄）不套用，只更新有帶的窗。
    if v_vendor = 'claude' and v_row ? 'windows' and v_new <> '[]'::jsonb
       and not (v_row ?| array['five_hour_pct', 'weekly_pct', 'reset_at', 'at', 'five_reset_at', 'week_reset_at']) then
      select coalesce(jsonb_agg(e order by i), '[]'::jsonb) into v_merged
        from jsonb_array_elements(v_merged) with ordinality t(e, i)
        where exists (select 1 from jsonb_array_elements(v_new) n where n->>'name' = e->>'name');
    end if;
    if jsonb_array_length(v_merged) > 4 then
      select jsonb_agg(s.e order by s.i) into v_merged from (
        select e, i from jsonb_array_elements(v_merged) with ordinality t(e, i) order by e->>'read_at' desc, i limit 4) s;
    end if;
    update relay.asn_user_accounts
      set windows = v_merged, plan = case when v_plan <> '' then v_plan else plan end,
          seen_at = v_now, seen_node = p_node, updated_at = v_now
      where user_id = v_user and vendor = v_vendor and account = v_email;
    -- Gemini 哪台在用（#374）：把這台的那一格換成這次回報的（current 照電腦端；最多留 20 台，新的在前）
    if v_vendor in ('gemini', 'minimax') then
      v_gemini := v_gemini || (v_vendor || chr(10) || v_email);
      update relay.asn_user_accounts
        set nodes = (select coalesce(jsonb_agg(x.e order by x.k), '[]'::jsonb) from (
            select e, k from (
              select (jsonb_build_object('node', p_node, 'current', coalesce(v_row->'current' = 'true'::jsonb, false),
                       'reported_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
                     || case when v_row->'login_failed' = 'true'::jsonb then jsonb_build_object('login_failed', true) else '{}'::jsonb end
                     || case when v_row->'login_incomplete' = 'true'::jsonb then jsonb_build_object('login_incomplete', true) else '{}'::jsonb end) e, 0::bigint k
              union all
              select e, k from jsonb_array_elements(nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node
            ) a order by k limit 20) x)
        where user_id = v_user and vendor = v_vendor and account = v_email;
    end if;
    v_count := v_count + 1;
  end loop;
  -- 這次回報沒有的 gemini 帳號：這台已經不用了，拿掉這台的那一格
  update relay.asn_user_accounts u
    set nodes = (select coalesce(jsonb_agg(e order by k), '[]'::jsonb) from jsonb_array_elements(u.nodes) with ordinality t(e, k) where e->>'node' is distinct from p_node)
    where u.user_id = v_user and u.vendor in ('gemini', 'minimax') and not ((u.vendor || chr(10) || u.account) = any(v_gemini))
      and exists (select 1 from jsonb_array_elements(u.nodes) e where e->>'node' = p_node);
  delete from relay.asn_user_accounts d
    using (select vendor, account from relay.asn_user_accounts where user_id = v_user
             order by seen_at desc, updated_at desc, created_at desc offset 100) x
    where d.user_id = v_user and d.vendor = x.vendor and d.account = x.account;
  return jsonb_build_object('ok', true, 'count', v_count, 'skipped', v_skipped) || v_extra;
end;
$function$;

revoke all on function public.asn_relay_acct_windows_clean(text, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_windows_clean(text, jsonb, text, timestamptz) to service_role;
revoke all on function public.asn_relay_acct_roster_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_roster_report(text, jsonb) to service_role;

commit;
