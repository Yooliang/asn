begin;

create or replace function relay.console_do_explore_import(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_doc jsonb;
  v_cats integer;
  v_there boolean;
  v_added jsonb := '{"news": 0, "products": 0, "ads": 0}';
  v_kept integer := 0;
  v_samples integer := 0;
  v_table text;
  v_now timestamptz := clock_timestamp();
  k record;
  x record;
  v_result jsonb;
begin
  lock table relay.explore_releases in share mode;
  lock table relay.explore_categories, relay.explore_news, relay.explore_products, relay.explore_ads in share row exclusive mode;
  v_doc := relay.explore_live();
  if (v_doc->>'rev')::bigint = 1 then
    return jsonb_build_object('error', 'nothing_live');
  end if;
  insert into relay.explore_categories (list, key, label, sub, sort)
    select l.list, c.value->>'key', c.value->>'label', c.value->>'sub', c.ordinality from (values ('news', 'news_categories'), ('products', 'product_categories')) l(list, field), jsonb_array_elements(v_doc->l.field) with ordinality c
    on conflict (list, key) do nothing;
  get diagnostics v_cats = row_count;
  for k in select u.kind from (values ('news'), ('products'), ('ads')) u(kind) loop
    v_table := relay.explore_table(k.kind);
    for x in select e.value as j, e.ordinality as n from jsonb_array_elements(v_doc->k.kind) with ordinality e order by e.ordinality loop
      if x.j->'sample' = 'true' then
        v_samples := v_samples + 1;
        continue;
      end if;
      execute format('select exists (select 1 from relay.%I t where t.key = $1)', v_table) into v_there using x.j->>'key';
      if v_there then
        v_kept := v_kept + 1;
        continue;
      end if;
      perform relay.explore_new(k.kind, x.j->>'key');
      perform relay.explore_put(k.kind, x.j->>'key', x.j - array['key', 'sample']);
      execute format('update relay.%I t set status = ''listed'', created_at = $2 where t.key = $1', v_table) using x.j->>'key', v_now - x.n * interval '1 millisecond';
      v_added := jsonb_set(v_added, array[k.kind], to_jsonb((v_added->>k.kind)::integer + 1));
    end loop;
  end loop;
  v_result := jsonb_build_object('rev', v_doc->'rev', 'added', v_added, 'categories', v_cats, 'kept', v_kept, 'samples', v_samples, 'same', relay.explore_body(v_doc) = relay.explore_body(relay.explore_next()));
  return jsonb_build_object('target', 'release/' || (v_doc->>'rev'), 'before', null, 'after', v_result, 'result', v_result);
end;
$function$;

revoke all on function relay.console_do_explore_import(uuid, jsonb) from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('explore_import', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
