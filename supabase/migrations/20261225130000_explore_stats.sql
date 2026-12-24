begin;

create table if not exists relay.explore_items (
  key text primary key,
  kind text not null,
  added_at timestamptz not null default now(),
  constraint explore_items_key_check check (key ~ '^[a-z0-9_-]{1,40}$'),
  constraint explore_items_kind_check check (kind in ('ad', 'news', 'product'))
);
alter table relay.explore_items enable row level security;
revoke all on relay.explore_items from public, anon, authenticated;

create table if not exists relay.explore_daily (
  day date not null,
  key text not null,
  kind text not null,
  shows bigint not null default 0,
  clicks bigint not null default 0,
  constraint explore_daily_pkey primary key (day, key),
  constraint explore_daily_key_check check (key ~ '^[a-z0-9_-]{1,40}$'),
  constraint explore_daily_kind_check check (kind in ('ad', 'news', 'product')),
  constraint explore_daily_counts_check check (shows >= 0 and clicks >= 0)
);
alter table relay.explore_daily enable row level security;
revoke all on relay.explore_daily from public, anon, authenticated;

create or replace function public.asn_relay_explore_items_set(p_items jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n integer;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 5000 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) e
    where coalesce(jsonb_typeof(e.value), '') <> 'object'
       or coalesce(e.value ->> 'key', '') !~ '^[a-z0-9_-]{1,40}$'
       or coalesce(e.value ->> 'kind', '') not in ('ad', 'news', 'product')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) <> count(distinct e.value ->> 'key') from jsonb_array_elements(p_items) e) then
    return jsonb_build_object('error', 'duplicate_key');
  end if;
  lock table relay.explore_items in share row exclusive mode;
  delete from relay.explore_items i where not exists (select 1 from jsonb_array_elements(p_items) e where e.value ->> 'key' = i.key);
  insert into relay.explore_items (key, kind)
    select e.value ->> 'key', e.value ->> 'kind' from jsonb_array_elements(p_items) e
    on conflict (key) do update set kind = excluded.kind;
  select count(*) into v_n from relay.explore_items;
  return jsonb_build_object('ok', true, 'items', v_n);
end;
$function$;
revoke all on function public.asn_relay_explore_items_set(jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_explore_items_set(jsonb) to service_role;

create or replace function public.asn_relay_explore_count(p_items jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n integer;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) e
    where coalesce(jsonb_typeof(e.value), '') <> 'object'
       or coalesce(e.value ->> 'key', '') !~ '^[a-z0-9_-]{1,40}$'
       or coalesce(e.value ->> 'shows', '') !~ '^[0-5]$'
       or coalesce(e.value ->> 'clicks', '') !~ '^[0-5]$') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) <> count(distinct e.value ->> 'key') from jsonb_array_elements(p_items) e) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  insert into relay.explore_daily as d (day, key, kind, shows, clicks)
    select (now() at time zone 'Asia/Taipei')::date, i.key, i.kind, (e.value ->> 'shows')::integer, (e.value ->> 'clicks')::integer
      from jsonb_array_elements(p_items) e
      join relay.explore_items i on i.key = e.value ->> 'key'
     where e.value ->> 'shows' <> '0' or e.value ->> 'clicks' <> '0'
     order by i.key
    on conflict (day, key) do update set shows = d.shows + excluded.shows, clicks = d.clicks + excluded.clicks, kind = excluded.kind;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'counted', v_n);
end;
$function$;
revoke all on function public.asn_relay_explore_count(jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_explore_count(jsonb) to service_role;

create or replace function public.asn_relay_explore_stats(p_from date, p_to date)
 returns table (day date, key text, kind text, shows bigint, clicks bigint)
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select d.day, d.key, d.kind, d.shows, d.clicks from relay.explore_daily d
   where d.day between p_from and least(p_to, p_from + 366) order by d.day, d.key;
$function$;
revoke all on function public.asn_relay_explore_stats(date, date) from public, anon, authenticated;
grant execute on function public.asn_relay_explore_stats(date, date) to service_role;

commit;
