begin;

create or replace function relay.console_do_explore_image_add(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_name text := p_args->>'name';
  v_path text := '/explore/img/' || v_name;
begin
  if coalesce(v_name, '') !~ '^[0-9a-f]{40}\.webp$' then return jsonb_build_object('error', 'bad_request'); end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'explore' and o.name = v_name) then
    return jsonb_build_object('error', 'image_missing');
  end if;
  return jsonb_build_object('target', v_name, 'before', null, 'after', jsonb_build_object('image', v_path), 'result', jsonb_build_object('image', v_path));
end;
$function$;
revoke all on function relay.console_do_explore_image_add(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('explore_image_add', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

create or replace function public.asn_relay_explore_images_unused(p_limit integer)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  return (
    with used as (
      select i #>> '{}' as image from relay.explore_releases r cross join lateral jsonb_path_query(r.doc, 'strict $.**.image') i
      union select n.image from relay.explore_news n
      union select p.image from relay.explore_products p
      union select a.image from relay.explore_ads a)
    select coalesce(jsonb_agg(x.name), '[]') from (
      select o.name from storage.objects o
        where o.bucket_id = 'explore' and o.name ~ '^[0-9a-f]{40}\.webp$'
          and greatest(o.created_at, o.updated_at) < now() - interval '7 days'
          and not exists (select 1 from used u where u.image = '/explore/img/' || o.name)
        order by o.name limit least(greatest(coalesce(p_limit, 0), 0), 100)) x);
end;
$function$;
revoke all on function public.asn_relay_explore_images_unused(integer) from public, anon, authenticated;
grant execute on function public.asn_relay_explore_images_unused(integer) to service_role;

commit;
