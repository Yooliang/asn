begin;

delete from relay.console_actions where action = 'explore_networks';
drop function if exists relay.console_do_explore_networks(uuid, jsonb);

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

drop function if exists relay.explore_put_network(jsonb, text, jsonb);
drop trigger if exists explore_product_affiliate on relay.explore_products;
drop function if exists relay.explore_product_affiliate();
drop function if exists relay.explore_pays(text);
alter table relay.explore_products drop constraint if exists explore_products_affiliate_network_fkey;
drop table if exists relay.affiliate_networks;

commit;
