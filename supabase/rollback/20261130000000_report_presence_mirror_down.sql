-- 回復 20261130000000_report_presence_mirror.sql：asn_relay_asn_presence_set 換回套用前的版本（逐字取自 20261112700000_presence_foreground.sql），
--   再刪掉 presence 的資料列與登記列（只刪 presence，其他 kind 不動）。
-- 提交前已開始的舊呼叫可能在刪除後又插入一列 presence（reports.kind 沒有外鍵）：套完再查一次，有就再刪。
--   select node from relay.reports where kind = 'presence';
begin;

create or replace function public.asn_relay_asn_presence_set(p_node text, p_window text, p_version text, p_status text, p_psm text, p_foreground boolean default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_window text := btrim(p_window);
  v_psm text := nullif(btrim(coalesce(p_psm, '')), '');
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_status = 'offline' then
    delete from relay.asn_presence where node = p_node and window_name = v_window;
    return jsonb_build_object('ok', true);
  end if;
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
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_presence_set(text, text, text, text, text, boolean) to service_role;

delete from relay.reports where kind = 'presence';
delete from relay.report_kinds where kind = 'presence';

commit;
