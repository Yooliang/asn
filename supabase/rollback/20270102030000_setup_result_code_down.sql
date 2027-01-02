begin;

do $do$
declare
  v_name text;
  v_edit record;
  v_fn oid;
  v_def text;
begin
  create temp table result_code_edits on commit drop as
    select * from (values
      (1, 'asn_relay_setup_result', 'p_replaced text DEFAULT NULL::text, p_code text DEFAULT NULL::text, p_params jsonb DEFAULT NULL::jsonb, p_replaced_code text DEFAULT NULL::text)', 'p_replaced text DEFAULT NULL::text)'),
      (2, 'asn_relay_setup_result', 'if p_ok is null or not relay.result_code_ok(p_code, p_params) or not relay.result_code_ok(p_replaced_code, null) then', 'if p_ok is null then'),
      (3, 'asn_relay_setup_result', 'replaced = nullif(btrim(v_replaced), ''''), code = p_code, params = p_params, replaced_code = p_replaced_code, updated_at', 'replaced = nullif(btrim(v_replaced), ''''), updated_at'),
      (4, 'asn_relay_setup_poll', '''電腦沒有回報結果，已逾時'', code = ''setup:no_report'', params = null, replaced_code = null, updated_at', '''電腦沒有回報結果，已逾時'', updated_at'),
      (5, 'asn_relay_setup_poll', '''這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN'', code = ''setup:relogin_outdated'', params = null, replaced_code = null, updated_at', '''這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN'', updated_at'),
      (6, 'asn_setup_status', '''detail'', ''電腦沒有回報結果，已逾時'', ''replaced'', null, ''at'', r.updated_at, ''code'', ''setup:no_report'', ''params'', null, ''replaced_code'', null)', '''detail'', ''電腦沒有回報結果，已逾時'', ''replaced'', null, ''at'', r.updated_at)'),
      (7, 'asn_setup_status', '      when r.status in (''done'', ''failed'') then jsonb_build_object(''state'', r.status, ''detail'', r.detail, ''replaced'', r.replaced, ''at'', r.updated_at, ''code'', r.code, ''params'', r.params, ''replaced_code'', r.replaced_code)
      else jsonb_build_object(''state'', r.status,', '      else jsonb_build_object(''state'', r.status,'),
      (8, 'asn_setup_code_fetch', '  if v_r.cipher is null then
    if v_r.status in (''done'', ''failed'') then
      return jsonb_build_object(''state'', ''waiting'', ''status'', v_r.status, ''detail'', v_r.detail, ''code'', v_r.code, ''params'', v_r.params);
    end if;
', '  if v_r.cipher is null then
'),
      (9, 'asn_relay_asn_update_result', 'p_detail text, p_code text DEFAULT NULL::text, p_params jsonb DEFAULT NULL::jsonb)', 'p_detail text)'),
      (10, 'asn_relay_asn_update_result', 'if p_ok is null or not relay.result_code_ok(p_code, p_params) then', 'if p_ok is null then'),
      (11, 'asn_relay_asn_update_result', 'detail = nullif(btrim(v_detail), ''''), code = p_code, params = p_params, updated_at', 'detail = nullif(btrim(v_detail), ''''), updated_at'),
      (12, 'asn_update_status', '                   when r.status = ''failed'' then jsonb_build_object(''state'', r.status, ''detail'', r.detail, ''at'', r.requested_at, ''code'', r.code, ''params'', r.params)
                   else jsonb_build_object(''state'', r.status,', '                   else jsonb_build_object(''state'', r.status,')
    ) t(at, fn, was, now);
  for v_name in select e.fn from result_code_edits e group by e.fn order by min(e.at) loop
    select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    v_def := pg_get_functiondef(v_fn);
    for v_edit in select * from result_code_edits e where e.fn = v_name order by e.at loop
      if array_length(string_to_array(v_def, v_edit.was), 1) is distinct from 2 then
        raise exception '%：找不到唯一一處「%」，沒有改', v_name, v_edit.was;
      end if;
      v_def := replace(v_def, v_edit.was, v_edit.now);
    end loop;
    if v_name in ('asn_relay_setup_result', 'asn_relay_asn_update_result') then
      execute format('drop function %s', v_fn::regprocedure);
    end if;
    execute v_def;
  end loop;
end
$do$;

revoke all on function public.asn_relay_setup_result(text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_setup_result(text, boolean, text, text) to service_role;
revoke all on function public.asn_relay_asn_update_result(text, boolean, text) from public, anon, authenticated;
grant execute on function public.asn_relay_asn_update_result(text, boolean, text) to service_role;

alter table relay.setup_requests drop column if exists replaced_code;
alter table relay.setup_requests drop column if exists params;
alter table relay.setup_requests drop column if exists code;
alter table relay.asn_update_requests drop column if exists params;
alter table relay.asn_update_requests drop column if exists code;
drop function if exists relay.result_code_ok(text, jsonb);

commit;
