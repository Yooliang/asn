begin;

alter table relay.account_switches drop constraint if exists account_switches_vendor_check;
alter table relay.account_switches add constraint account_switches_vendor_check check (vendor in ('claude', 'grok'));

commit;
