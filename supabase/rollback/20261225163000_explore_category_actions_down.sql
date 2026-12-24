begin;

delete from relay.console_actions where action in ('explore_cats', 'explore_cat_add', 'explore_cat_edit', 'explore_cat_order', 'explore_cat_delete');
drop function if exists relay.console_do_explore_cat_delete(uuid, jsonb);
drop function if exists relay.console_do_explore_cat_order(uuid, jsonb);
drop function if exists relay.console_do_explore_cat_edit(uuid, jsonb);
drop function if exists relay.console_do_explore_cat_add(uuid, jsonb);
drop function if exists relay.console_do_explore_cats(uuid, jsonb);
drop function if exists relay.explore_cat_room(text);
drop function if exists relay.explore_cat_take(jsonb);
drop function if exists relay.explore_cat_check(jsonb);
drop function if exists relay.explore_cat_list(text);
drop function if exists relay.explore_cat_view(relay.explore_categories);

commit;
