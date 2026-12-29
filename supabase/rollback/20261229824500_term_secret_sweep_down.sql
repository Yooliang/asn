begin;
select cron.unschedule('asn-term-secret-sweep') where exists (select 1 from cron.job where jobname = 'asn-term-secret-sweep');
commit;
