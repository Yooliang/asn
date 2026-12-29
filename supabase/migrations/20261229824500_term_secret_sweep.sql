begin;
select cron.unschedule('asn-term-secret-sweep') where exists (select 1 from cron.job where jobname = 'asn-term-secret-sweep');
select cron.schedule('asn-term-secret-sweep', '* * * * *', $$ select public.asn_relay_term_req_expire(); select public.asn_relay_secret_purge(); $$);
commit;
