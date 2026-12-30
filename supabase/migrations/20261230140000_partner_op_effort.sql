begin;

alter table relay.partner_ops add column if not exists effort text check (effort is null or effort ~ '^[a-z]{1,16}$');

create or replace function pg_temp.swap_once(p_def text, p_was text, p_now text) returns text language plpgsql as $f$
begin
  if array_length(string_to_array(p_def, p_was), 1) is distinct from 2 then
    raise exception '找不到唯一一處「%」，沒有改', p_was;
  end if;
  return replace(p_def, p_was, p_now);
end
$f$;

do $$
declare
  v_def text;
begin
  if to_regprocedure('public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid)') is not null then
    v_def := replace(pg_get_functiondef('public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid)'::regprocedure), E'\r', '');
    v_def := pg_temp.swap_once(v_def, 'p_client_id uuid DEFAULT NULL::uuid)', 'p_client_id uuid DEFAULT NULL::uuid, p_effort text DEFAULT NULL::text)');
    v_def := pg_temp.swap_once(v_def, '  if p_op = ''model'' and (p_model is null or p_model is not null and not relay.valid_model_id(p_model)) then', '  if p_op = ''model'' and p_effort is not null and p_effort !~ ''^[a-z]{1,16}$'' then
    return jsonb_build_object(''error'', ''bad_effort'');
  end if;
  if p_op = ''model'' and (p_model is null and p_effort is null or p_model is not null and not relay.valid_model_id(p_model)) then');
    v_def := pg_temp.swap_once(v_def, 'partner_id, client_id, with_handoff)', 'partner_id, client_id, with_handoff, effort)');
    v_def := pg_temp.swap_once(v_def, 'coalesce(p_model, '''') = ''with_handoff'')', 'coalesce(p_model, '''') = ''with_handoff'', case when p_op = ''model'' then p_effort end)');
    drop function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid);
    execute v_def;
  end if;

  v_def := replace(pg_get_functiondef('public.asn_relay_partner_op_pending(text)'::regprocedure), E'\r', '');
  if position('effort' in v_def) = 0 then
    v_def := pg_temp.swap_once(v_def, 'new_name, model, note,', 'new_name, model, effort, note,');
    v_def := pg_temp.swap_once(v_def, '''model'', t.model,', '''model'', t.model, ''effort'', t.effort,');
    execute v_def;
  end if;

  v_def := replace(pg_get_functiondef('public.asn_relay_partner_op_pending(text, boolean)'::regprocedure), E'\r', '');
  if position('effort' in v_def) = 0 then
    v_def := pg_temp.swap_once(v_def, '''model'', t.model,', '''model'', t.model, ''effort'', t.effort,');
    execute v_def;
  end if;
end
$$;

revoke all on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid, text) to service_role;

commit;
