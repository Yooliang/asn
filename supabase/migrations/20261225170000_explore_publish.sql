begin;

create or replace function relay.explore_live()
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select coalesce((select r.doc from relay.explore_releases r order by r.rev desc limit 1),
    '{"version": 1, "rev": 1, "news_categories": [], "product_categories": [], "news": [], "products": [], "ads": []}'::jsonb);
$function$;

create or replace function relay.explore_listed(p_kind text)
 returns jsonb
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v jsonb;
begin
  execute format('select coalesce(jsonb_agg(relay.explore_view(to_jsonb(t))->''item'' order by t.created_at desc, t.key), ''[]'') from relay.%I t where t.status = ''listed''', relay.explore_table(p_kind)) into v;
  return v;
end;
$function$;

create or replace function relay.explore_body(p_doc jsonb)
 returns jsonb
 language sql
 immutable
 set search_path to ''
as $function$
  select p_doc - array['rev', 'published_at'];
$function$;

create or replace function relay.explore_digest(p_doc jsonb)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select encode(sha256(convert_to(relay.explore_body(p_doc)::text, 'UTF8')), 'hex');
$function$;

create or replace function relay.explore_next()
 returns jsonb
 language sql
 volatile
 set search_path to ''
as $function$
  select jsonb_build_object('version', 1, 'rev', (relay.explore_live()->>'rev')::bigint + 1, 'published_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'news_categories', c.j->'news', 'product_categories', c.j->'products',
    'news', relay.explore_listed('news'), 'products', relay.explore_listed('products'), 'ads', relay.explore_listed('ads'))
    from (select relay.explore_cats() as j) c;
$function$;

create or replace function relay.explore_diff(p_old jsonb, p_new jsonb)
 returns jsonb
 language sql
 immutable
 set search_path to ''
as $function$
  select jsonb_object_agg(k.kind, (
      select jsonb_build_object(
        'added', coalesce(jsonb_agg(x.j order by x.n) filter (where x.was is null), '[]'),
        'changed', coalesce(jsonb_agg(x.j order by x.n) filter (where x.was is not null and x.now is not null and x.was <> x.now), '[]'),
        'removed', coalesce(jsonb_agg(x.j order by x.n) filter (where x.now is null), '[]'))
        from (select o.value as was, n.value as now, coalesce(n.ordinality, o.ordinality) as n,
            jsonb_build_object('key', coalesce(n.value, o.value)->>'key', 'title', coalesce(n.value, o.value)->>'title') as j
          from jsonb_array_elements(p_old->k.kind) with ordinality o
          full join jsonb_array_elements(p_new->k.kind) with ordinality n on n.value->>'key' = o.value->>'key') x))
    || jsonb_build_object('categories', (p_old->'news_categories', p_old->'product_categories') is distinct from (p_new->'news_categories', p_new->'product_categories'))
    from (values ('news'), ('products'), ('ads')) k(kind);
$function$;

create or replace function relay.explore_release(p_doc jsonb)
 returns bigint
 language plpgsql
 set search_path to ''
as $function$
declare
  v_rev bigint := (p_doc->>'rev')::bigint;
  v jsonb;
begin
  if octet_length(p_doc::text) > 262144 then
    raise exception using errcode = 'CNSL1', message = 'too_big';
  end if;
  insert into relay.explore_releases (rev, doc) values (v_rev, p_doc);
  v := public.asn_relay_explore_items_set((select coalesce(jsonb_agg(jsonb_build_object('key', e.value->>'key', 'kind', k.one)), '[]')
    from (values ('news', 'news'), ('products', 'product'), ('ads', 'ad')) k(kind, one), jsonb_array_elements(p_doc->k.kind) e));
  if v ? 'error' then
    raise exception 'explore items not saved: %', v->>'error';
  end if;
  return v_rev;
end;
$function$;

create or replace function relay.console_do_explore_mark(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_kind text := p_args->>'kind';
  v_table text := relay.explore_table(v_kind);
  v_to text := p_args->>'status';
  v_was jsonb := '[]';
  v_rows jsonb := '[]';
  x jsonb;
  v jsonb;
begin
  if coalesce(v_to, '') not in ('listed', 'unlisted') or jsonb_typeof(p_args->'items') is distinct from 'array' or jsonb_array_length(p_args->'items') not between 1 and 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for x in select e.value from jsonb_array_elements(p_args->'items') e order by e.value->>'key' loop
    v := relay.explore_take(v_kind, x->>'key', x->>'updated_at');
    if v_to = 'unlisted' and v->>'status' = 'draft' then
      return jsonb_build_object('error', 'never_listed');
    end if;
    v_was := v_was || jsonb_build_object('key', v->'key', 'status', v->'status');
    execute format('update relay.%I t set status = $1 where t.key = $2 returning to_jsonb(t)', v_table) into v using v_to, x->>'key';
    v_rows := v_rows || v;
  end loop;
  return jsonb_build_object('target', concat(v_kind, '/', case when jsonb_array_length(v_was) = 1 then v_was->0->>'key' else jsonb_array_length(v_was)::text end),
    'before', v_was, 'after', (select jsonb_agg(jsonb_build_object('key', r.value->'key', 'status', r.value->'status') order by r.ordinality) from jsonb_array_elements(v_rows) with ordinality r),
    'result', relay.explore_answer(v_kind, v_rows));
end;
$function$;

create or replace function relay.console_do_explore_check(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select jsonb_build_object('live_rev', o.doc->'rev', 'doc', n.doc, 'digest', relay.explore_digest(n.doc), 'same', relay.explore_body(o.doc) = relay.explore_body(n.doc), 'changes', relay.explore_diff(o.doc, n.doc),
    'unmarked', (select coalesce(jsonb_agg(p.key order by p.key), '[]') from relay.explore_products p
      where p.status = 'listed' and p.affiliate is not true and (p.affiliate_code is not null or p.affiliate_network is not null)))
    from (select relay.explore_live() as doc) o, (select relay.explore_next() as doc) n;
$function$;

create or replace function relay.console_do_explore_publish(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_old jsonb;
  v_new jsonb;
  v_rev bigint;
begin
  lock table relay.explore_releases in share row exclusive mode;
  lock table relay.explore_categories, relay.explore_news, relay.explore_products, relay.explore_ads in share mode;
  v_old := relay.explore_live();
  v_new := relay.explore_next();
  if p_args->'live_rev' is distinct from v_old->'rev' or p_args->>'digest' is distinct from relay.explore_digest(v_new) or p_args->>'checked' is distinct from p_args->>'digest' then
    return jsonb_build_object('error', 'changed_by_other');
  end if;
  if relay.explore_body(v_old) = relay.explore_body(v_new) then
    return jsonb_build_object('error', 'nothing_to_publish');
  end if;
  v_rev := relay.explore_release(v_new);
  return jsonb_build_object('target', 'explore/' || v_rev, 'before', jsonb_build_object('rev', v_old->'rev'),
    'after', jsonb_build_object('rev', v_rev, 'changes', relay.explore_diff(v_old, v_new)),
    'result', jsonb_build_object('rev', v_rev, 'published_at', v_new->'published_at'));
end;
$function$;

revoke all on function relay.explore_live(), relay.explore_listed(text), relay.explore_body(jsonb), relay.explore_digest(jsonb), relay.explore_next(), relay.explore_diff(jsonb, jsonb),
  relay.explore_release(jsonb), relay.console_do_explore_mark(uuid, jsonb), relay.console_do_explore_check(uuid, jsonb), relay.console_do_explore_publish(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('explore_mark', '{owner}', true),
  ('explore_check', '{owner}', false),
  ('explore_publish', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
