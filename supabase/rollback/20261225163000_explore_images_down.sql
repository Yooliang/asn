begin;

delete from relay.console_actions where action = 'explore_image_add';
drop function if exists relay.console_do_explore_image_add(uuid, jsonb);
drop function if exists public.asn_relay_explore_images_unused(integer);

commit;
