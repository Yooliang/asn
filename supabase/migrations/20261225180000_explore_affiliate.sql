begin;

create table if not exists relay.affiliate_networks (
  key text primary key check (key ~ '^[a-z0-9_]{1,24}$'),
  label text not null,
  pays boolean not null,
  sort integer not null default 0
);
alter table relay.affiliate_networks enable row level security;
revoke all on relay.affiliate_networks from public, anon, authenticated, service_role;
insert into relay.affiliate_networks (key, label, pays, sort) values ('shopee', '蝦皮', true, 0), ('none', '沒有分潤', false, 99) on conflict (key) do nothing;

alter table relay.explore_products drop constraint if exists explore_products_affiliate_network_fkey;
alter table relay.explore_products add constraint explore_products_affiliate_network_fkey foreign key (affiliate_network) references relay.affiliate_networks(key);

create or replace function relay.explore_pays(p_network text)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select exists (select 1 from relay.affiliate_networks n where n.key = p_network and n.pays);
$function$;

create or replace function relay.explore_product_affiliate()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if tg_op = 'UPDATE' and old.affiliate_code is not null and new.affiliate_code is distinct from old.affiliate_code then
    raise exception using errcode = 'CNSL1', message = 'code_fixed';
  end if;
  if new.affiliate_code is null then
    loop
      new.affiliate_code := left(md5(gen_random_uuid()::text), 10);
      exit when not exists (select 1 from relay.explore_products p where p.affiliate_code = new.affiliate_code);
    end loop;
  end if;
  if new.affiliate_network is not null then
    new.affiliate := relay.explore_pays(new.affiliate_network);
  end if;
  if new.url is not null then
    perform pg_advisory_xact_lock(hashtext('relay.explore_products.url'));
    if exists (select 1 from relay.explore_products p where p.key <> new.key and p.url = new.url and (relay.explore_pays(p.affiliate_network) or relay.explore_pays(new.affiliate_network))) then
      raise exception using errcode = 'CNSL1', message = 'link_taken';
    end if;
  end if;
  return new;
end;
$function$;
drop trigger if exists explore_product_affiliate on relay.explore_products;
create trigger explore_product_affiliate before insert or update on relay.explore_products for each row execute function relay.explore_product_affiliate();
update relay.explore_products set affiliate_code = null where affiliate_code is null;

create or replace function relay.explore_put_network(p_args jsonb, p_key text, p_row jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v jsonb;
begin
  if not p_args ? 'affiliate_network' then
    return p_row;
  end if;
  if p_args->>'kind' <> 'products' or (p_args->>'affiliate_network' is not null and not exists (select 1 from relay.affiliate_networks n where n.key = p_args->>'affiliate_network')) then
    raise exception using errcode = 'CNSL1', message = 'bad_network';
  end if;
  update relay.explore_products t set affiliate_network = p_args->>'affiliate_network' where t.key = p_key returning to_jsonb(t) into v;
  return v;
end;
$function$;

create or replace function relay.console_do_explore_networks(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select jsonb_build_object('networks', coalesce(jsonb_agg(jsonb_build_object('key', n.key, 'label', n.label, 'pays', n.pays) order by n.sort, n.key), '[]')) from relay.affiliate_networks n;
$function$;

create or replace function relay.console_do_explore_create(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_key text := relay.explore_new(p_args->>'kind', p_args->>'key');
  v jsonb := relay.explore_put_network(p_args, v_key, relay.explore_put(p_args->>'kind', v_key, coalesce(p_args->'item', '{}')));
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
  v jsonb := relay.explore_put_network(p_args, p_args->>'key', relay.explore_put(p_args->>'kind', p_args->>'key', coalesce(p_args->'item', '{}')));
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
  v_item jsonb;
  v_key text;
  v jsonb;
begin
  execute format('select to_jsonb(t) from relay.%I t where t.key = $1', relay.explore_table(p_args->>'kind')) into v_from using p_args->>'key';
  if v_from is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_item := (relay.explore_view(v_from)->'item') - 'key';
  if relay.explore_pays(v_from->>'affiliate_network') then
    v_item := v_item - 'url';
  end if;
  v_key := relay.explore_new(p_args->>'kind', null);
  v := relay.explore_put(p_args->>'kind', v_key, v_item);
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
      where p.status = 'listed' and p.affiliate is not true and relay.explore_pays(p.affiliate_network)),
    'no_network', (select coalesce(jsonb_agg(p.key order by p.key), '[]') from relay.explore_products p
      where p.status = 'listed' and p.affiliate and not relay.explore_pays(p.affiliate_network)))
    from (select relay.explore_live() as doc) o, (select relay.explore_next() as doc) n;
$function$;

revoke all on function relay.explore_pays(text), relay.explore_product_affiliate(), relay.explore_put_network(jsonb, text, jsonb), relay.console_do_explore_networks(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('explore_networks', '{owner}', false)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
