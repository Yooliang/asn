begin;

drop function if exists public.asn_relay_console(uuid, text, jsonb);
drop function if exists relay.console_do_log_list(uuid, jsonb);
drop function if exists relay.console_do_me(uuid, jsonb);
drop table if exists relay.console_actions;

do $$
begin
  if to_regclass('relay.console_roles') is not null and not exists (select 1 from relay.console_roles) then
    drop table relay.console_roles;
  end if;
  if to_regclass('relay.console_log') is not null and not exists (select 1 from relay.console_log) then
    drop table relay.console_log;
    drop function relay.console_log_append_only();
  end if;
end;
$$;

commit;
