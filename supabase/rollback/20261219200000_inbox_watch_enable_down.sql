begin;
select cron.unschedule('asn-inbox-watch') where exists (select 1 from cron.job where jobname = 'asn-inbox-watch');
select cron.schedule('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(false); $$);
commit;
