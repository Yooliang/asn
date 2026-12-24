begin;

delete from relay.console_actions where action = 'explore_import';
drop function if exists relay.console_do_explore_import(uuid, jsonb);

commit;
