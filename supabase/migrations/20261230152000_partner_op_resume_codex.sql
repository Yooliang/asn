begin;

do $$
declare
  v_fn oid;
  v_was text := 'v_engine not in (''claude'', ''pi'') then';
  v_now text := 'v_engine not in (''claude'', ''pi'', ''codex'') then';
  v_def text;
begin
  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_partner_op';
  v_def := pg_get_functiondef(v_fn);
  if position(v_now in v_def) > 0 then
    return;
  end if;
  if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
    raise exception 'asn_relay_partner_op：找不到唯一一處喚醒的引擎判斷，沒有改';
  end if;
  execute replace(v_def, v_was, v_now);
end
$$;

commit;
