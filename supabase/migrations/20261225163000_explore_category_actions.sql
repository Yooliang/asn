begin;

create or replace function relay.explore_cat_view(p_cat relay.explore_categories)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('key', p_cat.key, 'label', p_cat.label, 'sub', p_cat.sub, 'active', p_cat.active, 'updated_at', to_jsonb(p_cat.updated_at),
    'used', case p_cat.list when 'news' then (select count(*) from relay.explore_news n where n.category = p_cat.key) else (select count(*) from relay.explore_products g where g.category = p_cat.key) end);
$function$;

create or replace function relay.explore_cat_list(p_list text)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('list', p_list, 'entries', coalesce((select jsonb_agg(relay.explore_cat_view(c) order by c.sort, c.key) from relay.explore_categories c where c.list = p_list), '[]'));
$function$;

create or replace function relay.explore_cat_check(p_args jsonb)
 returns void
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v_label text := p_args->>'label';
  v_sub text := p_args->>'sub';
begin
  if coalesce(p_args->>'list', '') not in ('news', 'products') or coalesce(jsonb_typeof(p_args->'active'), 'boolean') <> 'boolean' then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  if p_args ? 'label' and (coalesce(jsonb_typeof(p_args->'label'), '') <> 'string' or btrim(v_label) = '' or char_length(v_label) > 12 or v_label ~ '[[:cntrl:]]') then
    raise exception using errcode = 'CNSL1', message = 'bad_label';
  end if;
  if v_sub is not null and (jsonb_typeof(p_args->'sub') <> 'string' or char_length(v_sub) > 24 or v_sub ~ '[[:cntrl:]]') then
    raise exception using errcode = 'CNSL1', message = 'bad_sub';
  end if;
end;
$function$;

create or replace function relay.explore_cat_take(p_args jsonb)
 returns relay.explore_categories
 language plpgsql
 set search_path to ''
as $function$
declare
  c relay.explore_categories;
begin
  perform relay.explore_cat_check(p_args);
  select * into c from relay.explore_categories x where x.list = p_args->>'list' and x.key = p_args->>'key' for update;
  if not found then
    raise exception using errcode = 'CNSL1', message = 'not_found';
  end if;
  if p_args->>'updated_at' is distinct from to_jsonb(c.updated_at)#>>'{}' then
    raise exception using errcode = 'CNSL1', message = 'changed_by_other';
  end if;
  return c;
end;
$function$;

create or replace function relay.explore_cat_room(p_list text)
 returns void
 language plpgsql
 set search_path to ''
as $function$
begin
  if (select count(*) from relay.explore_categories c where c.list = p_list and c.active) > 12 then
    raise exception using errcode = 'CNSL1', message = 'too_many';
  end if;
end;
$function$;

create or replace function relay.console_do_explore_cats(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
begin
  perform relay.explore_cat_check(p_args - 'label' - 'sub' - 'active');
  return relay.explore_cat_list(p_args->>'list');
end;
$function$;

create or replace function relay.console_do_explore_cat_add(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_list text := p_args->>'list';
  v_key text := coalesce(p_args->>'key', 'c-' || left(replace(gen_random_uuid()::text, '-', ''), 12));
  c relay.explore_categories;
begin
  perform relay.explore_cat_check(jsonb_build_object('label', null) || p_args);
  if v_key !~ '^[a-z0-9_-]{1,40}$' then
    return jsonb_build_object('error', 'bad_key');
  end if;
  perform pg_advisory_xact_lock(hashtext('relay.explore_categories'));
  insert into relay.explore_categories (list, key, label, sub, sort)
    values (v_list, v_key, btrim(p_args->>'label'), nullif(btrim(p_args->>'sub'), ''), (select coalesce(max(x.sort) + 1, 0) from relay.explore_categories x where x.list = v_list))
    on conflict do nothing returning * into c;
  if c.key is null then
    return jsonb_build_object('error', 'key_taken');
  end if;
  perform relay.explore_cat_room(v_list);
  return jsonb_build_object('target', concat('cats/', v_list, '/', v_key), 'before', null, 'after', relay.explore_cat_view(c), 'result', relay.explore_cat_list(v_list));
end;
$function$;

create or replace function relay.console_do_explore_cat_edit(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  c relay.explore_categories := relay.explore_cat_take(p_args);
  n relay.explore_categories;
begin
  perform pg_advisory_xact_lock(hashtext('relay.explore_categories'));
  update relay.explore_categories x set
      label = case when p_args ? 'label' then btrim(p_args->>'label') else x.label end,
      sub = case when p_args ? 'sub' then nullif(btrim(p_args->>'sub'), '') else x.sub end,
      active = coalesce((p_args->>'active')::boolean, x.active)
    where x.list = c.list and x.key = c.key returning * into n;
  perform relay.explore_cat_room(c.list);
  return jsonb_build_object('target', concat('cats/', c.list, '/', c.key), 'before', relay.explore_cat_view(c), 'after', relay.explore_cat_view(n), 'result', relay.explore_cat_list(c.list));
end;
$function$;

create or replace function relay.console_do_explore_cat_order(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_list text := p_args->>'list';
  v_old jsonb;
begin
  perform relay.explore_cat_check(p_args - 'label' - 'sub' - 'active');
  if coalesce(jsonb_typeof(p_args->'keys'), '') <> 'array' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('relay.explore_categories'));
  select coalesce(jsonb_agg(c.key order by c.sort, c.key), '[]') into v_old from relay.explore_categories c where c.list = v_list;
  if jsonb_array_length(v_old) <> jsonb_array_length(p_args->'keys') or not (v_old @> (p_args->'keys') and (p_args->'keys') @> v_old) then
    return jsonb_build_object('error', 'changed_by_other');
  end if;
  update relay.explore_categories c set sort = k.ordinality::integer from jsonb_array_elements_text(p_args->'keys') with ordinality k where c.list = v_list and c.key = k.value;
  return jsonb_build_object('target', concat('cats/', v_list), 'before', v_old, 'after', p_args->'keys', 'result', relay.explore_cat_list(v_list));
end;
$function$;

create or replace function relay.console_do_explore_cat_delete(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  c relay.explore_categories := relay.explore_cat_take(p_args);
  v jsonb := relay.explore_cat_view(c);
begin
  if (v->>'used')::integer > 0 then
    return jsonb_build_object('error', 'in_use');
  end if;
  delete from relay.explore_categories x where x.list = c.list and x.key = c.key;
  return jsonb_build_object('target', concat('cats/', c.list, '/', c.key), 'before', v, 'after', null, 'result', relay.explore_cat_list(c.list));
end;
$function$;

revoke all on function relay.explore_cat_view(relay.explore_categories), relay.explore_cat_list(text), relay.explore_cat_check(jsonb), relay.explore_cat_take(jsonb), relay.explore_cat_room(text),
  relay.console_do_explore_cats(uuid, jsonb), relay.console_do_explore_cat_add(uuid, jsonb), relay.console_do_explore_cat_edit(uuid, jsonb), relay.console_do_explore_cat_order(uuid, jsonb),
  relay.console_do_explore_cat_delete(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('explore_cats', '{owner}', false),
  ('explore_cat_add', '{owner}', true),
  ('explore_cat_edit', '{owner}', true),
  ('explore_cat_order', '{owner}', true),
  ('explore_cat_delete', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
