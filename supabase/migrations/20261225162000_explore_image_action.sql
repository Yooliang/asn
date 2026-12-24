begin;

create or replace function relay.console_do_explore_image_add(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_parts text[] := regexp_match(p_args->>'name', '^([0-9a-f]{24})\.(webp|png)$');
begin
  if v_parts is null or p_args->>'small_name' is distinct from v_parts[1] || '-s.' || v_parts[2] then
    return jsonb_build_object('error', 'bad_request');
  end if;
  return jsonb_build_object('target', concat('image/', p_args->>'name'), 'before', null,
    'after', jsonb_build_object('width', p_args->'width', 'height', p_args->'height', 'bytes', p_args->'bytes', 'small_bytes', p_args->'small_bytes'),
    'result', jsonb_build_object('image', concat('/explore/img/', p_args->>'name'), 'small', concat('/explore/img/', p_args->>'small_name'), 'width', p_args->'width', 'height', p_args->'height'));
end;
$function$;
revoke all on function relay.console_do_explore_image_add(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('explore_image_add', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
