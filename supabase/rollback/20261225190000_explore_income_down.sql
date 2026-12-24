begin;

delete from relay.console_actions where action in ('income_check', 'income_save', 'income_sum', 'income_list');
drop function if exists relay.console_do_income_list(uuid, jsonb);
drop function if exists relay.console_do_income_sum(uuid, jsonb);
drop function if exists relay.console_do_income_save(uuid, jsonb);
drop function if exists relay.console_do_income_check(uuid, jsonb);
drop function if exists relay.explore_income_between(jsonb);
drop function if exists relay.explore_income_source(text);
drop function if exists relay.explore_income_brief(text, jsonb);
drop function if exists relay.explore_income_plan(text, jsonb);
drop function if exists relay.explore_income_rows(jsonb);
drop function if exists relay.explore_income_when(text);

do $$
begin
  if to_regclass('relay.explore_income') is not null and not exists (select 1 from relay.explore_income) then
    drop table relay.explore_income;
  end if;
end;
$$;

commit;
