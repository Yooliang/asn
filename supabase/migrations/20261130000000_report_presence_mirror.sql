-- #2161 2d-1：在線回報（presence）由後台鏡寫進回報匯流排（只做後台；用戶端、relay 函式、畫面都不改，沒有任何讀端改讀新表）。
-- 內容：
--   1. relay.report_kinds 登記 kind「presence」。enabled=false：asn_relay_report／asn_relay_report_get 還不收也不給讀；
--      鏡寫是函式內直接寫表，不受它影響。客戶端改走 report 時才打開，打開前要讓新路徑的欄位檢查和舊路徑一致。
--   2. asn_relay_asn_presence_set 以 20261112700000_presence_foreground.sql 的版本整支重寫，簽章、回傳值、授權、原有判斷與寫入不變，
--      只在原本回 ok 的兩條路（離線刪列之後、上線寫入之後）多寫一列 relay.reports (node, 'presence')。
--      鏡寫包在自己的子交易：失敗只記資料庫警告（節點代號與 sqlstate），在線寫入／刪除照樣成立。
--      鏡寫不經 asn_relay_report：不做頻率限制、不計入 relay.report_rate、不敲門鈴。
-- 已知限制（讀端切換前要解）：新表一台一列、最後寫的贏；離線是留一列 status='offline'，不是刪列。
-- 回復：supabase/sql/rollback/20261130000000_report_presence_mirror_down.sql
begin;

insert into relay.report_kinds (kind, mode, spec, validator, max_bytes, keepalive_seconds, min_interval_seconds, read_scope, enabled)
  values ('presence', 'snapshot',
    '{"fields":{"window_name":{"type":"string","max":40},"version":{"type":"string","max":40},"status":{"type":"enum","values":["online","away","busy","offline"]},"psm":{"type":"string","max":80},"foreground":{"type":"bool"}},"required":["window_name","status"],"allow_email":["window_name","psm"],"allow_secret":["window_name","psm"]}'::jsonb,
    null, 1024, 30, 1, 'self', false)
  on conflict (kind) do nothing;

create or replace function public.asn_relay_asn_presence_set(p_node text, p_window text, p_version text, p_status text, p_psm text, p_foreground boolean default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_window text := btrim(p_window);
  v_psm text := nullif(btrim(coalesce(p_psm, '')), '');
  -- 鏡寫用的變數不給初值：計算一律寫在子交易的 begin 之後，丟錯才接得到。
  v_payload jsonb;
  v_lock_timeout text;
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_status = 'offline' then
    delete from relay.asn_presence where node = p_node and window_name = v_window;
  else
    if p_status is null or p_status not in ('online', 'away', 'busy')
       or p_version is null or p_version !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$'
       or (v_psm is not null and (char_length(v_psm) > 80 or v_psm ~ '[[:cntrl:]]')) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.asn_presence where node = p_node and window_name = v_window)
       and (select count(*) from relay.asn_presence where node = p_node) >= 20 then
      return jsonb_build_object('error', 'too_many');
    end if;
    insert into relay.asn_presence (node, window_name, version, status, psm, updated_at, fg_at)
      values (p_node, v_window, p_version, p_status, v_psm, now(), case when p_foreground is false then null else now() end)
    on conflict (node, window_name) do update
      set version = excluded.version, status = excluded.status, psm = excluded.psm, updated_at = excluded.updated_at, fg_at = excluded.fg_at;
  end if;
  -- 鏡寫進回報匯流排（一台一列）
  begin
    -- 語句逾時 when others 接不到；把等鎖上限設成 1 秒，等太久就變成接得到的錯誤。失敗時這個設定跟著子交易回復。
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    if p_status = 'offline' then
      -- 離線路徑沒有檢查版本與個人訊息，所以只帶視窗名與狀態
      v_payload := jsonb_build_object('window_name', v_window, 'status', 'offline');
    else
      v_payload := jsonb_build_object('window_name', v_window, 'version', p_version, 'status', p_status);
      if v_psm is not null then
        v_payload := v_payload || jsonb_build_object('psm', v_psm);
      end if;
      if p_foreground is not null then
        v_payload := v_payload || jsonb_build_object('foreground', p_foreground);
      end if;
    end if;
    -- hash、size 的算法與 asn_relay_report 相同；changed_at 只有 hash 改變才更新
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'presence', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = excluded.payload, hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    -- 只帶節點代號與 sqlstate，不帶回報內容或錯誤訊息原文
    raise warning 'presence 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean) to service_role;

commit;
