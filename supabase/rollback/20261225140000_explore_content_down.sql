begin;

drop function if exists public.asn_relay_explore_content();
drop table if exists relay.explore_releases;
drop policy if exists explore_no_client_access on storage.objects;
update storage.buckets set public = false where id = 'explore';

commit;
