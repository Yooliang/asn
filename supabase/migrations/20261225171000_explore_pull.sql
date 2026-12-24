begin;

create or replace function relay.console_do_explore_pull(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_kind text := p_args->>'kind';
  v_key text := p_args->>'key';
  v_table text := relay.explore_table(v_kind);
  v_old jsonb;
  v_was jsonb;
  v_left jsonb;
  v_at text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_rev bigint;
begin
  lock table relay.explore_releases in share row exclusive mode;
  v_old := relay.explore_live();
  select jsonb_agg(e.value order by e.ordinality) filter (where e.value->>'key' = v_key)->0, coalesce(jsonb_agg(e.value order by e.ordinality) filter (where e.value->>'key' <> v_key), '[]')
    into v_was, v_left from jsonb_array_elements(v_old->v_kind) with ordinality e;
  if v_was is null then
    return jsonb_build_object('error', 'not_live');
  end if;
  v_rev := relay.explore_release(v_old || jsonb_build_object('rev', (v_old->>'rev')::bigint + 1, 'published_at', v_at, v_kind, v_left));
  execute format('update relay.%I t set status = ''unlisted'' where t.key = $1 and t.status = ''listed''', v_table) using v_key;
  return jsonb_build_object('target', v_kind || '/' || v_key, 'before', jsonb_build_object('rev', v_old->'rev', 'item', v_was),
    'after', jsonb_build_object('rev', v_rev), 'result', jsonb_build_object('rev', v_rev, 'published_at', v_at));
end;
$function$;

revoke all on function relay.console_do_explore_pull(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('explore_pull', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
