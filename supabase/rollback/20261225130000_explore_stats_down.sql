begin;

drop function if exists public.asn_relay_explore_stats(date, date);
drop function if exists public.asn_relay_explore_count(jsonb);
drop function if exists public.asn_relay_explore_items_set(jsonb);
drop table if exists relay.explore_daily;
drop table if exists relay.explore_items;

commit;
