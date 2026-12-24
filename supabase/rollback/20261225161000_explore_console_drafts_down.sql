begin;

delete from relay.console_actions where action in ('explore_list', 'explore_get', 'explore_create', 'explore_update', 'explore_copy', 'explore_delete');
drop function if exists relay.console_do_explore_delete(uuid, jsonb);
drop function if exists relay.console_do_explore_copy(uuid, jsonb);
drop function if exists relay.console_do_explore_update(uuid, jsonb);
drop function if exists relay.console_do_explore_create(uuid, jsonb);
drop function if exists relay.console_do_explore_get(uuid, jsonb);
drop function if exists relay.console_do_explore_list(uuid, jsonb);
drop function if exists relay.explore_new(text, text);
drop function if exists relay.explore_put(text, text, jsonb);
drop function if exists relay.explore_take(text, text, text);
drop function if exists relay.explore_answer(text, jsonb);
drop function if exists relay.explore_cats();
drop function if exists relay.explore_view(jsonb);
drop function if exists relay.explore_table(text);

commit;
