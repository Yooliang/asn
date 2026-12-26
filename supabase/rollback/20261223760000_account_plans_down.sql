begin;

do $do$
begin
  if exists (select 1 from relay.account_payments) then
    raise exception 'account_plans_down: relay.account_payments has rows';
  end if;
  if exists (select 1 from relay.account_plans) then
    raise exception 'account_plans_down: relay.account_plans has rows';
  end if;
end;
$do$;

drop function if exists public.asn_account_plan(uuid);
drop table if exists relay.account_payments;
drop table if exists relay.account_plans;

commit;
