begin;

create or replace function relay.setup_relogin_phone_version_ok(p_version text)
 returns boolean language sql immutable set search_path to ''
as $function$
  select relay.setup_version_ok(p_version)
     and coalesce(
       string_to_array(substring(p_version from '^([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})(?![0-9])'), '.')::int[] >= array[9999, 0, 0],
       false);
$function$;
revoke all on function relay.setup_relogin_phone_version_ok(text) from public, anon, authenticated;

commit;
