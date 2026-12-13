begin;

create or replace function relay.online_window() returns interval
 language sql immutable set search_path to ''
as $function$
  select interval '3 minutes'
$function$;
revoke all on function relay.online_window() from public, anon, authenticated;
grant execute on function relay.online_window() to service_role;

commit;
