begin;

delete from relay.console_actions where action in ('explore_releases', 'explore_rollback_check', 'explore_rollback');
drop function if exists relay.console_do_explore_rollback(uuid, jsonb);
drop function if exists relay.console_do_explore_rollback_check(uuid, jsonb);
drop function if exists relay.console_do_explore_releases(uuid, jsonb);
drop function if exists relay.explore_back(jsonb, jsonb);
drop function if exists relay.explore_doc(text);
drop index if exists relay.console_log_explore_rev;
drop trigger if exists explore_release_keep on relay.explore_releases;
drop function if exists relay.explore_release_keep();

commit;
