begin;

set local lock_timeout = '5s';

select cron.unschedule('asn-screen-read-sweep') where exists (select 1 from cron.job where jobname = 'asn-screen-read-sweep');

drop function if exists public.asn_relay_screen_read_get(text, uuid);
drop function if exists public.asn_relay_screen_read_answer(text, uuid, jsonb);
drop function if exists public.asn_relay_screen_read_take(text);
drop function if exists public.asn_relay_screen_read_ask(text, text, jsonb);
drop function if exists relay.screen_reader_for(text);
drop function if exists relay.screen_reads_sweep();
drop function if exists relay.screen_read_owned(text, uuid);
drop table if exists relay.screen_read_counts;
drop table if exists relay.screen_reads;

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
begin
  execute replace(v_def, ', ''screen_read''', '');
end
$patch$;
update relay.nodes set caps = nullif(caps - 'screen_read', '{}'::jsonb) where caps ? 'screen_read';

commit;
