begin;

alter table relay.partner_ops add column if not exists with_handoff boolean not null default false;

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
  v_def := pg_get_functiondef('public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text, uuid)'::regprocedure);
  if position('with_handoff' in v_def) = 0 then
    v_def := pg_temp.swap_once(v_def, 'note, partner_id, client_id)', 'note, partner_id, client_id, with_handoff)');
    v_def := pg_temp.swap_once(v_def, 'v_pid, p_client_id)', 'v_pid, p_client_id, p_op = ''handover'' and coalesce(p_model, '''') = ''with_handoff'')');
    execute v_def;
  end if;

  v_def := pg_get_functiondef('public.asn_relay_partner_op_pending(text)'::regprocedure);
  if position('with_handoff' in v_def) = 0 then
    v_def := pg_temp.swap_once(v_def, 'model, note, requested_by', 'model, note, with_handoff, requested_by');
    v_def := pg_temp.swap_once(v_def, '''note'', t.note,', '''note'', t.note, ''with_handoff'', t.with_handoff,');
    execute v_def;
  end if;

  v_def := pg_get_functiondef('public.asn_relay_partner_op_pending(text, boolean)'::regprocedure);
  if position('with_handoff' in v_def) = 0 then
    execute pg_temp.swap_once(v_def, '''note'', t.note,', '''note'', t.note, ''with_handoff'', t.with_handoff,');
  end if;
end
$$;

commit;
