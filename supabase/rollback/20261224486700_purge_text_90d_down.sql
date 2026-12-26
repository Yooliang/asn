begin;

select cron.unschedule('relay-purge-text-90d');

commit;
