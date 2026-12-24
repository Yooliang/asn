begin;

delete from relay.console_actions where action = 'explore_image_add';
drop function if exists relay.console_do_explore_image_add(uuid, jsonb);

commit;
