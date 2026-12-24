begin;

create table if not exists relay.explore_categories (
  list text not null check (list in ('news', 'products')),
  key text not null check (key ~ '^[a-z0-9_-]{1,40}$'),
  label text,
  sub text,
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (list, key)
);

create table if not exists relay.explore_news (
  key text primary key check (key ~ '^[a-z0-9_-]{1,40}$'),
  title text,
  url text,
  lang text,
  start text,
  "end" text,
  image text,
  platforms text[],
  category text,
  summary text,
  points text[],
  source text,
  source_lang text,
  source_date text,
  status text not null default 'draft' check (status in ('draft', 'listed', 'unlisted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp()
);

create table if not exists relay.explore_products (
  key text primary key check (key ~ '^[a-z0-9_-]{1,40}$'),
  title text,
  url text,
  lang text,
  start text,
  "end" text,
  image text,
  platforms text[],
  category text,
  shop text,
  price numeric,
  currency text,
  affiliate boolean,
  affiliate_network text check (affiliate_network ~ '^[a-z0-9_]{1,24}$'),
  affiliate_code text unique check (affiliate_code ~ '^[a-z0-9]{1,24}$'),
  status text not null default 'draft' check (status in ('draft', 'listed', 'unlisted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp()
);

create table if not exists relay.explore_ads (
  key text primary key check (key ~ '^[a-z0-9_-]{1,40}$'),
  title text,
  url text,
  lang text,
  start text,
  "end" text,
  image text,
  platforms text[],
  shop text,
  sub text,
  cta text,
  status text not null default 'draft' check (status in ('draft', 'listed', 'unlisted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp()
);

alter table relay.explore_categories enable row level security;
alter table relay.explore_news enable row level security;
alter table relay.explore_products enable row level security;
alter table relay.explore_ads enable row level security;
revoke all on relay.explore_categories, relay.explore_news, relay.explore_products, relay.explore_ads from public, anon, authenticated, service_role;

create or replace function relay.explore_category_guard()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if (new.list, new.key) is distinct from (old.list, old.key) then
    raise exception using errcode = 'CNSL1', message = 'key_fixed';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;
revoke all on function relay.explore_category_guard() from public, anon, authenticated, service_role;

create or replace function relay.explore_item_guard()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception using errcode = 'CNSL1', message = 'was_listed';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('relay.explore_item_keys'));
    if exists (select 1 from relay.explore_news x where x.key = new.key)
       or exists (select 1 from relay.explore_products x where x.key = new.key)
       or exists (select 1 from relay.explore_ads x where x.key = new.key) then
      raise exception using errcode = 'CNSL1', message = 'key_taken';
    end if;
    return new;
  end if;
  if new.key is distinct from old.key then
    raise exception using errcode = 'CNSL1', message = 'key_fixed';
  end if;
  if new.status = 'draft' and old.status <> 'draft' then
    raise exception using errcode = 'CNSL1', message = 'was_listed';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;
revoke all on function relay.explore_item_guard() from public, anon, authenticated, service_role;

drop trigger if exists explore_category_guard on relay.explore_categories;
create trigger explore_category_guard before update on relay.explore_categories for each row execute function relay.explore_category_guard();
drop trigger if exists explore_item_guard on relay.explore_news;
create trigger explore_item_guard before insert or update or delete on relay.explore_news for each row execute function relay.explore_item_guard();
drop trigger if exists explore_item_guard on relay.explore_products;
create trigger explore_item_guard before insert or update or delete on relay.explore_products for each row execute function relay.explore_item_guard();
drop trigger if exists explore_item_guard on relay.explore_ads;
create trigger explore_item_guard before insert or update or delete on relay.explore_ads for each row execute function relay.explore_item_guard();

commit;
