begin;

create or replace function relay.roster_stuck_mark(p_status text, p_detail text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case when p_status in ('stopped', 'login-required', 'quota', 'limit', 'unavailable') then p_status else '' end
    || case when p_detail in (
    '等你回答：權限',
    '等你回答：信任資料夾',
    '等你回答：匯入資料夾外的檔',
    '卡在略過權限警告',
    '等你回答：第一次用 Claude',
    '等你回答：開始前的問題',
    '需要登入',
    '等你貼授權碼',
    '額度用完',
    '額度用完：等你選',
    '等你回答：換帳號',
    '等你回答：計畫',
    '等你回答：問題',
    '需要人工確認',
    '等你回答：切換模型',
    '等你確認：外來訊息'
  ) then p_detail else '' end;
$function$;

revoke all on function relay.roster_stuck_mark(text, text) from public, anon, authenticated;

do $bell$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_roster(text, jsonb)'::regprocedure), E'\r', '');
  v_step jsonb;
begin
  if position('relay.roster_stuck_mark' in v_def) = 0 then
    for v_step in select s from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('was', 'jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, '''')) order by r.name)', 'now', 'jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''''), relay.roster_stuck_mark(r.status, r.detail)) order by r.name)'),
      jsonb_build_object('was', 'coalesce(jsonb_agg(r.name order by r.name), ''[]''::jsonb)', 'now', 'coalesce(jsonb_agg(jsonb_build_array(r.name, relay.roster_stuck_mark(r.status, r.detail)) order by r.name), ''[]''::jsonb)')
    )) as t(s) loop
      if char_length(v_def) - char_length(replace(v_def, v_step->>'was', '')) <> char_length(v_step->>'was') * 2 then
        raise exception 'asn_relay_roster 的內容和預期不同，停住的畫面接不上去';
      end if;
      v_def := replace(v_def, v_step->>'was', v_step->>'now');
    end loop;
    execute v_def;
  end if;
end
$bell$;

commit;
