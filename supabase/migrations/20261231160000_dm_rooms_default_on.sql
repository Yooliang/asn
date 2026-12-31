begin;

set local lock_timeout = '5s';

create or replace function relay.dm_rooms_on(p_user uuid) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select case t.features -> 'dm_rooms' when 'false'::jsonb then false else true end
       from relay.tenants t where t.owner_user = p_user),
    false)
$function$;

commit;
