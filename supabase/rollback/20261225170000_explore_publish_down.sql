begin;

delete from relay.console_actions where action in ('explore_mark', 'explore_check', 'explore_publish');
drop function if exists relay.console_do_explore_publish(uuid, jsonb);
drop function if exists relay.console_do_explore_check(uuid, jsonb);
drop function if exists relay.console_do_explore_mark(uuid, jsonb);
drop function if exists relay.explore_release(jsonb);
drop function if exists relay.explore_diff(jsonb, jsonb);
drop function if exists relay.explore_next();
drop function if exists relay.explore_digest(jsonb);
drop function if exists relay.explore_body(jsonb);
drop function if exists relay.explore_listed(text);
drop function if exists relay.explore_live();

commit;
