begin;

create or replace function relay.explore_release_keep()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  raise exception 'explore_releases is append only';
end;
$function$;
drop trigger if exists explore_release_keep on relay.explore_releases;
create trigger explore_release_keep before update or delete or truncate on relay.explore_releases
  for each statement execute function relay.explore_release_keep();

create index if not exists console_log_explore_rev on relay.console_log ((after->>'rev')) where action in ('explore_publish', 'explore_pull', 'explore_rollback');

create or replace function relay.explore_doc(p_rev text)
 returns jsonb
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v jsonb;
begin
  if coalesce(p_rev, '') !~ '^[0-9]{1,15}$' then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  select r.doc into v from relay.explore_releases r where r.rev = p_rev::bigint;
  if v is null then
    raise exception using errcode = 'CNSL1', message = 'not_found';
  end if;
  return v;
end;
$function$;

create or replace function relay.explore_back(p_live jsonb, p_doc jsonb)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('target', x.target, 'title', x.title, 'pulled', x.pulled) order by x.target), '[]')
    from (
      select k.kind || '/' || (e.value->>'key') as target, e.value->>'title' as title,
          exists (select 1 from relay.console_log l where l.action = 'explore_pull' and l.target = k.kind || '/' || (e.value->>'key') and (l.after->>'rev')::bigint > (p_doc->>'rev')::bigint) as pulled,
          coalesce(n.status, p.status, a.status) = 'unlisted' as unlisted
        from (values ('news'), ('products'), ('ads')) k(kind)
        cross join jsonb_array_elements(p_doc->k.kind) e
        left join relay.explore_news n on k.kind = 'news' and n.key = e.value->>'key'
        left join relay.explore_products p on k.kind = 'products' and p.key = e.value->>'key'
        left join relay.explore_ads a on k.kind = 'ads' and a.key = e.value->>'key'
        where not exists (select 1 from jsonb_array_elements(p_live->k.kind) o where o.value->>'key' = e.value->>'key')) x
    where x.pulled or x.unlisted;
$function$;

create or replace function relay.console_do_explore_releases(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_before bigint;
  v_rows jsonb;
begin
  if p_args ? 'before_rev' then
    if coalesce(p_args->>'before_rev', '') !~ '^[0-9]{1,15}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_before := (p_args->>'before_rev')::bigint;
  end if;
  select coalesce(jsonb_agg(x.j order by x.rev desc), '[]') into v_rows from (
    select r.rev, jsonb_build_object('rev', r.rev, 'published_at', r.published_at, 'action', l.action, 'user_id', l.user_id, 'from_rev', l.after->'from_rev',
        'name', (select t.owner_name from relay.tenants t where t.owner_user = l.user_id),
        'changes', relay.explore_diff(coalesce(w.doc, '{"news": [], "products": [], "ads": []}'), r.doc)) as j
      from (select c.* from relay.explore_releases c where v_before is null or c.rev < v_before order by c.rev desc limit 21) r
      left join lateral (select o.doc from relay.explore_releases o where o.rev < r.rev order by o.rev desc limit 1) w on true
      left join lateral (select g.action, g.user_id, g.after from relay.console_log g
        where g.action in ('explore_publish', 'explore_pull', 'explore_rollback') and g.after->>'rev' = r.rev::text order by g.id desc limit 1) l on true) x;
  return jsonb_build_object('live_rev', relay.explore_live()->'rev', 'releases', case when jsonb_array_length(v_rows) > 20 then v_rows - 20 else v_rows end, 'has_more', jsonb_array_length(v_rows) > 20);
end;
$function$;

create or replace function relay.console_do_explore_rollback_check(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select jsonb_build_object('live_rev', o.doc->'rev', 'rev', n.doc->'rev', 'doc', n.doc, 'same', relay.explore_body(o.doc) = relay.explore_body(n.doc),
    'changes', relay.explore_diff(o.doc, n.doc), 'back', relay.explore_back(o.doc, n.doc))
    from (select relay.explore_live() as doc) o, (select relay.explore_doc(p_args->>'rev') as doc) n;
$function$;

create or replace function relay.console_do_explore_rollback(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_old jsonb;
  v_to jsonb;
  v_new jsonb;
  v_back jsonb;
  v_rev bigint;
begin
  lock table relay.explore_releases in share row exclusive mode;
  lock table relay.explore_news, relay.explore_products, relay.explore_ads in share mode;
  v_old := relay.explore_live();
  v_to := relay.explore_doc(p_args->>'rev');
  if p_args->'live_rev' is distinct from v_old->'rev' then
    return jsonb_build_object('error', 'changed_by_other');
  end if;
  if relay.explore_body(v_old) = relay.explore_body(v_to) then
    return jsonb_build_object('error', 'nothing_to_publish');
  end if;
  select coalesce(jsonb_agg(e.value->'target' order by e.value->>'target'), '[]') into v_back from jsonb_array_elements(relay.explore_back(v_old, v_to)) e;
  if v_back <> '[]' and not coalesce(jsonb_typeof(p_args->'back') = 'array' and p_args->'back' @> v_back, false) then
    return jsonb_build_object('error', 'needs_confirm');
  end if;
  v_new := v_to || jsonb_build_object('rev', (v_old->>'rev')::bigint + 1, 'published_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  v_rev := relay.explore_release(v_new);
  return jsonb_build_object('target', 'explore/' || v_rev, 'before', jsonb_build_object('rev', v_old->'rev'),
    'after', jsonb_build_object('rev', v_rev, 'from_rev', v_to->'rev', 'changes', relay.explore_diff(v_old, v_new), 'back', v_back),
    'result', jsonb_build_object('rev', v_rev, 'from_rev', v_to->'rev', 'published_at', v_new->'published_at'));
end;
$function$;

revoke all on function relay.explore_release_keep(), relay.explore_doc(text), relay.explore_back(jsonb, jsonb), relay.console_do_explore_releases(uuid, jsonb),
  relay.console_do_explore_rollback_check(uuid, jsonb), relay.console_do_explore_rollback(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('explore_releases', '{owner}', false),
  ('explore_rollback_check', '{owner}', false),
  ('explore_rollback', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
