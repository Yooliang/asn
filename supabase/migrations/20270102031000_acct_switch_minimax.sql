begin;

alter table relay.account_switches drop constraint if exists account_switches_vendor_check;
alter table relay.account_switches add constraint account_switches_vendor_check check (vendor in ('claude', 'grok', 'codex', 'minimax'));

do $$
declare
  v_fn oid;
  v_was text := 'p_vendor not in (''claude'', ''grok'', ''codex'') then';
  v_now text := 'p_vendor not in (''claude'', ''grok'', ''codex'', ''minimax'') then';
  v_def text;
begin
  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_acct_switch';
  v_def := pg_get_functiondef(v_fn);
  if position(v_now in v_def) > 0 then
    return;
  end if;
  if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
    raise exception 'asn_relay_acct_switch：找不到唯一一處廠商判斷，沒有改';
  end if;
  execute replace(v_def, v_was, v_now);
end
$$;

commit;
