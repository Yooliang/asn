begin;

delete from relay.console_actions where action in ('income_preview', 'income_import', 'income_list', 'income_totals');
drop function if exists relay.console_do_income_totals(uuid, jsonb);
drop function if exists relay.console_do_income_list(uuid, jsonb);
drop function if exists relay.console_do_income_import(uuid, jsonb);
drop function if exists relay.console_do_income_preview(uuid, jsonb);
drop function if exists relay.income_day(text);
drop function if exists relay.income_view(relay.income_entries);
drop function if exists relay.income_summary(text, timestamptz, jsonb);
drop function if exists relay.income_args(jsonb);
drop function if exists relay.income_compare(text, timestamptz, jsonb);
drop function if exists relay.income_problem(jsonb);
drop function if exists relay.income_time(text);

do $do$
begin
  if to_regclass('relay.income_entries') is not null and not exists (select 1 from relay.income_entries) then
    drop table relay.income_entries;
  end if;
end;
$do$;

commit;
