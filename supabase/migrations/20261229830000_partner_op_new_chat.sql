begin;

alter table relay.partner_ops drop constraint if exists partner_ops_op_check;
alter table relay.partner_ops add constraint partner_ops_op_check
  check (op in ('info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove', 'interrupt', 'new_chat'));

do $$
declare
  v_fn oid;
  v_was text := '''remove'', ''interrupt'')';
  v_now text := '''remove'', ''interrupt'', ''new_chat'')';
  v_def text;
begin
  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_partner_op';
  v_def := pg_get_functiondef(v_fn);
  if position(v_now in v_def) > 0 then
    return;
  end if;
  if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
    raise exception 'asn_relay_partner_op：找不到唯一一處「%」，沒有改', v_was;
  end if;
  execute replace(v_def, v_was, v_now);
end
$$;

commit;
