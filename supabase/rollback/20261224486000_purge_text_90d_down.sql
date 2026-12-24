begin;

select cron.unschedule('relay-purge-requests-90d');
select cron.unschedule('relay-purge-attempts');

commit;
