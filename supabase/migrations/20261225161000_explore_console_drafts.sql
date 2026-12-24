begin;

create or replace function relay.explore_table(p_kind text)
 returns text
 language plpgsql
 immutable
 set search_path to ''
as $function$
begin
  if p_kind is null or p_kind not in ('news', 'products', 'ads') then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  return 'explore_' || p_kind;
end;
$function$;

create or replace function relay.explore_view(p_row jsonb)
 returns jsonb
 language sql
 immutable
 set search_path to ''
as $function$
  select jsonb_build_object(
    'item', jsonb_strip_nulls(p_row - array['status', 'created_at', 'updated_at', 'affiliate_network', 'affiliate_code']),
    'status', p_row->'status', 'created_at', p_row->'created_at', 'updated_at', p_row->'updated_at',
    'affiliate_network', p_row->'affiliate_network', 'affiliate_code', p_row->'affiliate_code');
$function$;

create or replace function relay.explore_cats()
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('news', coalesce(jsonb_agg(c.j order by c.sort, c.key) filter (where c.list = 'news'), '[]'),
    'products', coalesce(jsonb_agg(c.j order by c.sort, c.key) filter (where c.list = 'products'), '[]'))
    from (select x.list, x.key, x.sort, jsonb_strip_nulls(jsonb_build_object('key', x.key, 'label', x.label, 'sub', x.sub)) as j
      from relay.explore_categories x where x.active) c;
$function$;

create or replace function relay.explore_answer(p_kind text, p_rows jsonb)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('kind', p_kind, 'cats', relay.explore_cats(),
    'entries', coalesce((select jsonb_agg(relay.explore_view(e.value) order by e.ordinality) from jsonb_array_elements(p_rows) with ordinality e), '[]'));
$function$;

create or replace function relay.explore_take(p_kind text, p_key text, p_seen text)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v jsonb;
begin
  execute format('select to_jsonb(t) from relay.%I t where t.key = $1 for update', relay.explore_table(p_kind)) into v using p_key;
  if v is null then
    raise exception using errcode = 'CNSL1', message = 'not_found';
  end if;
  if p_seen is distinct from v->>'updated_at' then
    raise exception using errcode = 'CNSL1', message = 'changed_by_other';
  end if;
  return v;
end;
$function$;

create or replace function relay.explore_put(p_kind text, p_key text, p_item jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_table text := relay.explore_table(p_kind);
  v_sets text;
  v_bad integer;
  v jsonb;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' or octet_length(p_item::text) > 20000 then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  select string_agg(quote_ident(a.attname) || ' = r.' || quote_ident(a.attname), ', '), count(*) filter (where a.attname is null or not case format_type(a.atttypid, null)
      when 'text' then jsonb_typeof(e.value) in ('string', 'null')
      when 'numeric' then jsonb_typeof(e.value) in ('number', 'null')
      when 'boolean' then jsonb_typeof(e.value) in ('boolean', 'null')
      when 'text[]' then jsonb_typeof(e.value) = 'null' or (jsonb_typeof(e.value) = 'array' and not jsonb_path_exists(e.value, '$[*] ? (@.type() != "string")'))
      else false end)
    into v_sets, v_bad
    from jsonb_each(p_item) e
    left join pg_catalog.pg_attribute a on a.attrelid = format('relay.%I', v_table)::regclass and a.attnum > 0 and not a.attisdropped and a.attname = e.key
      and a.attname not in ('key', 'status', 'created_at', 'updated_at', 'affiliate_network', 'affiliate_code');
  if v_bad > 0 then
    raise exception using errcode = 'CNSL1', message = 'bad_field';
  end if;
  if v_sets is not null then
    execute format('update relay.%I t set %s from jsonb_populate_record(null::relay.%I, $1) r where t.key = $2', v_table, v_sets, v_table) using p_item, p_key;
  end if;
  execute format('select to_jsonb(t) from relay.%I t where t.key = $1', v_table) into v using p_key;
  return v;
end;
$function$;

create or replace function relay.explore_new(p_kind text, p_key text)
 returns text
 language plpgsql
 set search_path to ''
as $function$
declare
  v_table text := relay.explore_table(p_kind);
  v_key text := coalesce(p_key, left(p_kind, 1) || '-' || left(replace(gen_random_uuid()::text, '-', ''), 12));
begin
  if v_key !~ '^[a-z0-9_-]{1,40}$' then
    raise exception using errcode = 'CNSL1', message = 'bad_key';
  end if;
  execute format('insert into relay.%I (key) values ($1)', v_table) using v_key;
  return v_key;
end;
$function$;

create or replace function relay.console_do_explore_list(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_table text := relay.explore_table(p_args->>'kind');
  v_rows jsonb;
  v_total integer;
begin
  if coalesce(p_args->>'page', '0') !~ '^[0-9]{1,4}$' or char_length(coalesce(p_args->>'q', '')) > 60 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  execute format($q$
    with hit as (
      select to_jsonb(t) as j, t.created_at, t.key from relay.%I t
       where ($1->>'status' is null or t.status = $1->>'status')
         and ($1->>'category' is null or to_jsonb(t)->>'category' = $1->>'category')
         and strpos(lower(concat_ws(' ', t.key, t.title, to_jsonb(t)->>'shop', to_jsonb(t)->>'source')), lower(btrim(coalesce($1->>'q', '')))) > 0)
    select (select count(*) from hit),
      (select coalesce(jsonb_agg(p.j order by p.created_at desc, p.key), '[]') from (select * from hit order by created_at desc, key limit 50 offset 50 * coalesce($1->>'page', '0')::integer) p)
  $q$, v_table) into v_total, v_rows using p_args;
  return relay.explore_answer(p_args->>'kind', v_rows) || jsonb_build_object('total', v_total);
end;
$function$;

create or replace function relay.console_do_explore_get(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v jsonb;
begin
  execute format('select to_jsonb(t) from relay.%I t where t.key = $1', relay.explore_table(p_args->>'kind')) into v using p_args->>'key';
  if v is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  return relay.explore_answer(p_args->>'kind', jsonb_build_array(v));
end;
$function$;

create or replace function relay.console_do_explore_create(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_key text := relay.explore_new(p_args->>'kind', p_args->>'key');
  v jsonb := relay.explore_put(p_args->>'kind', v_key, coalesce(p_args->'item', '{}'));
begin
  return jsonb_build_object('target', concat(p_args->>'kind', '/', v_key), 'before', null, 'after', relay.explore_view(v), 'result', relay.explore_answer(p_args->>'kind', jsonb_build_array(v)));
end;
$function$;

create or replace function relay.console_do_explore_update(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_old jsonb := relay.explore_take(p_args->>'kind', p_args->>'key', p_args->>'updated_at');
  v jsonb := relay.explore_put(p_args->>'kind', p_args->>'key', p_args->'item');
begin
  return jsonb_build_object('target', concat(p_args->>'kind', '/', p_args->>'key'), 'before', relay.explore_view(v_old), 'after', relay.explore_view(v), 'result', relay.explore_answer(p_args->>'kind', jsonb_build_array(v)));
end;
$function$;

create or replace function relay.console_do_explore_copy(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_from jsonb;
  v_key text;
  v jsonb;
begin
  execute format('select to_jsonb(t) from relay.%I t where t.key = $1', relay.explore_table(p_args->>'kind')) into v_from using p_args->>'key';
  if v_from is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_key := relay.explore_new(p_args->>'kind', null);
  v := relay.explore_put(p_args->>'kind', v_key, (relay.explore_view(v_from)->'item') - 'key');
  return jsonb_build_object('target', concat(p_args->>'kind', '/', v_key), 'before', null, 'after', relay.explore_view(v), 'result', relay.explore_answer(p_args->>'kind', jsonb_build_array(v)));
end;
$function$;

create or replace function relay.console_do_explore_delete(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_old jsonb := relay.explore_take(p_args->>'kind', p_args->>'key', p_args->>'updated_at');
begin
  execute format('delete from relay.%I t where t.key = $1', relay.explore_table(p_args->>'kind')) using p_args->>'key';
  return jsonb_build_object('target', concat(p_args->>'kind', '/', p_args->>'key'), 'before', relay.explore_view(v_old), 'after', null, 'result', jsonb_build_object('deleted', p_args->>'key'));
end;
$function$;

revoke all on function relay.explore_table(text), relay.explore_view(jsonb), relay.explore_cats(), relay.explore_answer(text, jsonb), relay.explore_take(text, text, text),
  relay.explore_put(text, text, jsonb), relay.explore_new(text, text), relay.console_do_explore_list(uuid, jsonb), relay.console_do_explore_get(uuid, jsonb),
  relay.console_do_explore_create(uuid, jsonb), relay.console_do_explore_update(uuid, jsonb), relay.console_do_explore_copy(uuid, jsonb),
  relay.console_do_explore_delete(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('explore_list', '{owner}', false),
  ('explore_get', '{owner}', false),
  ('explore_create', '{owner}', true),
  ('explore_update', '{owner}', true),
  ('explore_copy', '{owner}', true),
  ('explore_delete', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
