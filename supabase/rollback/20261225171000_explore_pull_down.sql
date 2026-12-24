begin;

delete from relay.console_actions where action = 'explore_pull';
drop function if exists relay.console_do_explore_pull(uuid, jsonb);

commit;
