begin;

create table if not exists relay.explore_releases (
  rev bigint primary key,
  doc jsonb not null,
  published_at timestamptz not null default now(),
  constraint explore_releases_rev_check check (rev > 1),
  constraint explore_releases_doc_check check (jsonb_typeof(doc) = 'object' and doc -> 'rev' is not distinct from to_jsonb(rev)),
  constraint explore_releases_size_check check (octet_length(doc::text) <= 262144)
);
alter table relay.explore_releases enable row level security;
revoke all on relay.explore_releases from public, anon, authenticated;

create or replace function public.asn_relay_explore_content()
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object('rev', coalesce(max(r.rev), 1), 'doc', (select x.doc from relay.explore_releases x order by x.rev desc limit 1)) from relay.explore_releases r;
$function$;
revoke all on function public.asn_relay_explore_content() from public, anon, authenticated;
grant execute on function public.asn_relay_explore_content() to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('explore', 'explore', true, 307200, array['image/webp', 'image/png'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists explore_no_client_access on storage.objects;
create policy explore_no_client_access on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'explore')
  with check (bucket_id <> 'explore');

commit;
