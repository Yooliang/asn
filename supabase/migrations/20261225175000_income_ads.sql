begin;

alter table relay.income_entries add column if not exists ad_key text;
alter table relay.income_entries add column if not exists runs_from date;
alter table relay.income_entries add column if not exists runs_to date;
alter table relay.income_entries add column if not exists tax_included boolean;
alter table relay.income_entries add column if not exists received_on date;
alter table relay.income_entries drop constraint if exists income_ad_check;
alter table relay.income_entries add constraint income_ad_check check (case when kind = 'ad'
  then source = 'direct' and ad_key is not null and runs_from is not null and runs_to is not null and runs_to >= runs_from and runs_to - runs_from < 1100 and tax_included is not null
    and state in ('completed', 'paid') and (state = 'paid') = (received_on is not null)
  else source <> 'direct' and ad_key is null and runs_from is null and runs_to is null and tax_included is null and received_on is null end);

create or replace function relay.income_date(p jsonb)
 returns date
 language plpgsql
 immutable
 set search_path to ''
as $function$
begin
  if jsonb_typeof(p) is distinct from 'string' or p #>> '{}' !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return (p #>> '{}')::date;
exception when data_exception then
  return null;
end;
$function$;

create or replace function relay.income_share(p_amount numeric, p_from date, p_to date, p_until date)
 returns numeric
 language sql
 immutable
 set search_path to ''
as $function$
  select round(p_amount * least(greatest(p_until - p_from, 0), p_to - p_from + 1) / (p_to - p_from + 1), 2);
$function$;

create or replace function relay.income_parts(p_from date, p_to date)
 returns table (e relay.income_entries, month text, amount numeric)
 language sql
 stable
 set search_path to ''
as $function$
  select x, to_char(x.ordered_at at time zone 'Asia/Taipei', 'YYYY-MM'), x.amount from relay.income_entries x
    where x.kind <> 'ad' and (p_from is null or x.ordered_at >= p_from::timestamp at time zone 'Asia/Taipei') and (p_to is null or x.ordered_at < (p_to + 1)::timestamp at time zone 'Asia/Taipei')
  union all
  select x, to_char(m.day, 'YYYY-MM'), relay.income_share(x.amount, x.runs_from, x.runs_to, least((m.day + interval '1 month')::date, p_to + 1)) - relay.income_share(x.amount, x.runs_from, x.runs_to, greatest(m.day::date, p_from))
    from relay.income_entries x, generate_series(date_trunc('month', x.runs_from::timestamp), date_trunc('month', x.runs_to::timestamp), interval '1 month') m(day)
    where x.kind = 'ad' and (p_from is null or (x.runs_to >= p_from and m.day + interval '1 month' > p_from)) and (p_to is null or (x.runs_from <= p_to and m.day <= p_to));
$function$;

create or replace function relay.console_do_income_totals(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_from date := (relay.income_day(p_args->>'from') at time zone 'Asia/Taipei')::date;
  v_to date := (relay.income_day(p_args->>'to') at time zone 'Asia/Taipei')::date;
begin
  return (with e as (
      select (x.e).id, (x.e).kind, (x.e).state, (x.e).reason, (x.e).same_item, (x.e).currency, x.amount, x.month, coalesce(p.key, (x.e).ad_key) as key, coalesce(p.title, a.title) as title
        from relay.income_parts(v_from, v_to) x left join relay.explore_products p on p.affiliate_code = (x.e).code left join relay.explore_ads a on a.key = (x.e).ad_key
    ), sums as (
      select case when grouping(e.key) = 0 then 'products' when grouping(e.month) = 0 then 'months' else 'totals' end as part, e.key, e.month, e.currency,
          jsonb_build_object('currency', e.currency, 'orders', count(*) filter (where e.kind = 'order' and e.reason is null), 'other_items', count(*) filter (where e.kind = 'order' and e.reason is null and e.same_item is false),
            'estimated', coalesce(sum(e.amount) filter (where e.state = 'estimated'), 0), 'completed', coalesce(sum(e.amount) filter (where e.state = 'completed'), 0),
            'approved', coalesce(sum(e.amount) filter (where e.state = 'approved'), 0), 'paid', coalesce(sum(e.amount) filter (where e.state = 'paid'), 0),
            'earned', coalesce(sum(e.amount) filter (where e.state in ('approved', 'paid')), 0), 'ads', coalesce(sum(e.amount) filter (where e.kind = 'ad' and e.state in ('approved', 'paid')), 0)) as j,
          max(e.title) as title, bool_or(e.kind = 'ad') as ad
        from e group by grouping sets ((e.currency), (e.currency, e.month), (e.currency, e.key))
    )
    select jsonb_build_object('totals', coalesce(jsonb_agg(s.j order by s.currency) filter (where s.part = 'totals'), '[]'),
      'months', coalesce(jsonb_agg(s.j || jsonb_build_object('month', s.month) order by s.month desc, s.currency) filter (where s.part = 'months'), '[]'),
      'products', coalesce(jsonb_agg(s.j || jsonb_build_object('key', s.key, 'title', s.title, 'ad', s.ad) order by (s.j->>'earned')::numeric desc, s.key, s.currency) filter (where s.part = 'products'), '[]'),
      'reported', (select coalesce(jsonb_object_agg(q.source, q.at), '{}') from (select i.source, max(i.reported_at) as at from relay.income_entries i where i.kind <> 'ad' group by i.source) q))
      from sums s);
end;
$function$;

create or replace function relay.console_do_income_ad_save(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_from date := relay.income_date(p_args->'runs_from');
  v_to date := relay.income_date(p_args->'runs_to');
  v_got date := relay.income_date(p_args->'received_on');
  v_amount numeric;
  v_was relay.income_entries;
  v_now relay.income_entries;
begin
  if jsonb_typeof(p_args->'amount') is distinct from 'number' or jsonb_typeof(p_args->'tax_included') is distinct from 'boolean' or coalesce(p_args->>'currency', '') !~ '^[A-Z]{3}$' or v_from is null or v_to is null
     or (coalesce(jsonb_typeof(p_args->'received_on'), 'null') <> 'null' and v_got is null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_amount := (p_args->>'amount')::numeric;
  if v_amount not between 0 and 999999999 or round(v_amount, 2) <> v_amount or v_to < v_from or v_to - v_from >= 1100 or v_got > (now() at time zone 'Asia/Taipei')::date then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_args ? 'id' then
    if jsonb_typeof(p_args->'id') is distinct from 'number' or p_args->>'id' !~ '^[0-9]{1,18}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    select * into v_was from relay.income_entries e where e.id = (p_args->>'id')::bigint and e.kind = 'ad' for update;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    if p_args->>'updated_at' is distinct from to_jsonb(v_was)->>'updated_at' then
      return jsonb_build_object('error', 'changed_by_other');
    end if;
    if p_args->>'ad' is distinct from v_was.ad_key then
      return jsonb_build_object('error', 'key_fixed');
    end if;
    update relay.income_entries e set amount = v_amount, currency = p_args->>'currency', tax_included = (p_args->>'tax_included')::boolean, runs_from = v_from, runs_to = v_to, received_on = v_got,
        state = case when v_got is null then 'completed' else 'paid' end, ordered_at = v_from::timestamp at time zone 'Asia/Taipei', reported_at = now(), updated_at = clock_timestamp()
      where e.id = v_was.id returning * into v_now;
  else
    if not exists (select 1 from relay.explore_ads a where a.key = p_args->>'ad') then
      return jsonb_build_object('error', 'not_found');
    end if;
    insert into relay.income_entries (kind, source, order_no, ad_key, amount, currency, tax_included, runs_from, runs_to, received_on, state, ordered_at, reported_at)
      values ('ad', 'direct', replace(gen_random_uuid()::text, '-', ''), p_args->>'ad', v_amount, p_args->>'currency', (p_args->>'tax_included')::boolean, v_from, v_to, v_got,
        case when v_got is null then 'completed' else 'paid' end, v_from::timestamp at time zone 'Asia/Taipei', now()) returning * into v_now;
  end if;
  return jsonb_build_object('target', 'income/ad/' || v_now.id, 'before', case when v_was.id is not null then relay.income_view(v_was) end, 'after', relay.income_view(v_now), 'result', jsonb_build_object('entry', relay.income_view(v_now)));
end;
$function$;

create or replace function relay.console_do_income_ad_delete(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_was relay.income_entries;
begin
  if coalesce(p_args->>'id', '') !~ '^[0-9]{1,18}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_was from relay.income_entries e where e.id = (p_args->>'id')::bigint and e.kind = 'ad' for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_args->>'updated_at' is distinct from to_jsonb(v_was)->>'updated_at' then
    return jsonb_build_object('error', 'changed_by_other');
  end if;
  delete from relay.income_entries e where e.id = v_was.id;
  return jsonb_build_object('target', 'income/ad/' || v_was.id, 'before', relay.income_view(v_was), 'after', null, 'result', jsonb_build_object('deleted', v_was.id));
end;
$function$;

revoke all on function relay.income_date(jsonb), relay.income_share(numeric, date, date, date), relay.income_parts(date, date), relay.console_do_income_totals(uuid, jsonb), relay.console_do_income_ad_save(uuid, jsonb), relay.console_do_income_ad_delete(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values ('income_ad_save', '{owner}', true), ('income_ad_delete', '{owner}', true)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
