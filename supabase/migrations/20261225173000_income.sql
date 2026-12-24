begin;

create table if not exists relay.income_entries (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('order', 'clawback', 'ad')),
  source text not null check (source ~ '^[a-z0-9_]{1,24}$'),
  order_no text not null check (order_no ~ '^[A-Za-z0-9_-]{1,64}$'),
  line text not null default '' check (line ~ '^[A-Za-z0-9_-]{0,64}$'),
  of_id bigint references relay.income_entries(id),
  code text check (char_length(code) between 1 and 64),
  bought text check (char_length(bought) between 1 and 200),
  same_item boolean,
  order_amount numeric(14, 2) not null default 0 check (order_amount >= 0),
  amount numeric(14, 2) not null,
  voided numeric(14, 2),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  state text not null check (state in ('estimated', 'completed', 'approved', 'paid')),
  reason text check (char_length(reason) between 1 and 200),
  ordered_at timestamptz not null,
  completed_at timestamptz,
  reported_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint income_sign_check check (case when kind = 'clawback' then amount < 0 and of_id is not null and state = 'paid' and reason is not null else amount >= 0 and of_id is null end)
);
create unique index if not exists income_entries_once on relay.income_entries (source, order_no, line) where kind <> 'clawback';
create index if not exists income_entries_when on relay.income_entries (ordered_at desc, id desc);
create index if not exists income_entries_of on relay.income_entries (of_id) where of_id is not null;
alter table relay.income_entries enable row level security;
revoke all on relay.income_entries from public, anon, authenticated, service_role;

create or replace function relay.income_time(p text)
 returns timestamptz
 language plpgsql
 immutable
 set search_path to ''
 set timezone to 'UTC'
as $function$
begin
  if coalesce(p, '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$' then
    return null;
  end if;
  return p::timestamptz;
exception when data_exception then
  return null;
end;
$function$;

create or replace function relay.income_problem(r jsonb)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when jsonb_typeof(r) is distinct from 'object' then 'bad_row'
    when exists (select 1 from jsonb_object_keys(r) k where k not in ('order_no', 'line', 'code', 'bought', 'same_item', 'order_amount', 'amount', 'currency', 'state', 'reason', 'ordered_at', 'completed_at')) then 'unknown_field'
    when jsonb_typeof(r->'order_no') is distinct from 'string' or r->>'order_no' !~ '^[A-Za-z0-9_-]{1,64}$' then 'order_no'
    when coalesce(jsonb_typeof(r->'line'), 'null') not in ('string', 'null') or coalesce(r->>'line', '') !~ '^[A-Za-z0-9_-]{0,64}$' then 'line'
    when coalesce(jsonb_typeof(r->'code'), 'null') not in ('string', 'null') or char_length(r->>'code') > 64 or r->>'code' ~ '[[:cntrl:]]' then 'code'
    when coalesce(jsonb_typeof(r->'bought'), 'null') not in ('string', 'null') or char_length(r->>'bought') > 200 or r->>'bought' ~ '[[:cntrl:]]' then 'bought'
    when coalesce(jsonb_typeof(r->'same_item'), 'null') not in ('boolean', 'null') then 'same_item'
    when jsonb_typeof(r->'order_amount') is distinct from 'number' or (r->>'order_amount')::numeric not between 0 and 999999999 or round((r->>'order_amount')::numeric, 2) <> (r->>'order_amount')::numeric then 'order_amount'
    when jsonb_typeof(r->'amount') is distinct from 'number' or (r->>'amount')::numeric not between 0 and 999999999 or round((r->>'amount')::numeric, 2) <> (r->>'amount')::numeric then 'amount'
    when jsonb_typeof(r->'currency') is distinct from 'string' or r->>'currency' !~ '^[A-Z]{3}$' then 'currency'
    when coalesce(r->>'state', '') not in ('estimated', 'completed', 'approved', 'paid') then 'state'
    when coalesce(jsonb_typeof(r->'reason'), 'null') not in ('string', 'null') or char_length(r->>'reason') > 200 or r->>'reason' ~ '[[:cntrl:]]' then 'reason'
    when relay.income_time(r->>'ordered_at') is null then 'ordered_at'
    when coalesce(r->>'completed_at', '') <> '' and relay.income_time(r->>'completed_at') is null then 'completed_at'
  end;
$function$;

create or replace function relay.income_compare(p_source text, p_at timestamptz, p_rows jsonb)
 returns table (n bigint, verdict text, problem text, r jsonb, was relay.income_entries, amount numeric, back numeric, matched boolean)
 language sql
 stable
 set search_path to ''
as $function$
  with given as (
    select e.ordinality as n, e.value as r, relay.income_problem(e.value) as problem from jsonb_array_elements(p_rows) with ordinality e
  ), ok as (
    select g.n, g.r, coalesce(g.problem, case when count(*) over (partition by g.r->>'order_no', coalesce(g.r->>'line', '')) > 1 then 'twice' end) as problem,
        nullif(btrim(g.r->>'reason'), '') as reason
      from given g
  ), seen as (
    select o.*, w as was, case when o.problem is not null then null when o.reason is null then (o.r->>'amount')::numeric else 0 end as amount,
        coalesce(w.amount, 0) + coalesce((select sum(b.amount) from relay.income_entries b where b.of_id = w.id), 0) as kept
      from ok o left join relay.income_entries w on o.problem is null and w.kind <> 'clawback' and w.source = p_source and w.order_no = o.r->>'order_no' and w.line = coalesce(o.r->>'line', '')
  )
  select s.n, case
      when s.problem is not null then 'bad'
      when (s.was).id is null then 'new'
      when (s.was).kind <> 'order' or (s.was).currency <> s.r->>'currency' then 'bad'
      when (s.was).reported_at > p_at then 'older'
      when (s.was).state = 'paid' then case when s.amount < s.kept then 'clawback' when s.amount > s.kept then 'bad' else 'same' end
      when ((s.was).code, (s.was).bought, (s.was).same_item, (s.was).order_amount, (s.was).amount, (s.was).state, (s.was).reason, (s.was).ordered_at, (s.was).completed_at) is not distinct from
        (nullif(s.r->>'code', ''), nullif(s.r->>'bought', ''), (s.r->>'same_item')::boolean, case when s.reason is null then (s.r->>'order_amount')::numeric else 0 end, s.amount, s.r->>'state', s.reason, relay.income_time(s.r->>'ordered_at'), relay.income_time(s.r->>'completed_at')) then 'same'
      else 'changed' end,
    case when s.problem is not null then s.problem when (s.was).id is null then null when (s.was).kind <> 'order' then 'other_kind' when (s.was).currency <> s.r->>'currency' then 'currency_changed'
      when (s.was).reported_at <= p_at and (s.was).state = 'paid' and s.amount > s.kept then 'more_than_paid' end,
    s.r, s.was, s.amount, s.amount - s.kept,
    exists (select 1 from relay.explore_products p where p.affiliate_code = s.r->>'code')
    from seen s order by s.n;
$function$;

create or replace function relay.income_args(p_args jsonb)
 returns timestamptz
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v_at timestamptz := relay.income_time(p_args->>'reported_at');
begin
  if coalesce(p_args->>'source', '') !~ '^[a-z0-9_]{1,24}$' or p_args->>'source' = 'direct' or v_at is null or v_at > now() + interval '1 day'
     or jsonb_typeof(p_args->'rows') is distinct from 'array' or jsonb_array_length(p_args->'rows') not between 1 and 500 then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  return v_at;
end;
$function$;

create or replace function relay.income_summary(p_source text, p_at timestamptz, p_rows jsonb)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('new', count(*) filter (where c.verdict = 'new'), 'changed', count(*) filter (where c.verdict = 'changed'), 'clawback', count(*) filter (where c.verdict = 'clawback'),
      'same', count(*) filter (where c.verdict = 'same'), 'older', count(*) filter (where c.verdict = 'older'), 'unmatched', count(*) filter (where c.verdict <> 'bad' and not c.matched),
      'problems', coalesce(jsonb_agg(jsonb_build_object('row', c.n, 'order_no', left(c.r->>'order_no', 64), 'problem', c.problem) order by c.n) filter (where c.verdict = 'bad'), '[]'))
    from relay.income_compare(p_source, p_at, p_rows) c;
$function$;

create or replace function relay.console_do_income_preview(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select relay.income_summary(p_args->>'source', relay.income_args(p_args), p_args->'rows');
$function$;

create or replace function relay.console_do_income_import(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_source text := p_args->>'source';
  v_at timestamptz := relay.income_args(p_args);
  v_sum jsonb;
  c record;
begin
  lock table relay.income_entries in share row exclusive mode;
  v_sum := relay.income_summary(v_source, v_at, p_args->'rows');
  if v_sum->'problems' <> '[]' then
    return jsonb_build_object('error', 'bad_rows');
  end if;
  for c in select * from relay.income_compare(v_source, v_at, p_args->'rows') loop
    if c.verdict in ('new', 'changed') then
      insert into relay.income_entries as t (kind, source, order_no, line, code, bought, same_item, order_amount, amount, voided, currency, state, reason, ordered_at, completed_at, reported_at)
        values ('order', v_source, c.r->>'order_no', coalesce(c.r->>'line', ''), nullif(c.r->>'code', ''), nullif(c.r->>'bought', ''), (c.r->>'same_item')::boolean,
          case when nullif(btrim(c.r->>'reason'), '') is null then (c.r->>'order_amount')::numeric else 0 end, c.amount,
          case when nullif(btrim(c.r->>'reason'), '') is not null then nullif((c.r->>'amount')::numeric, 0) end,
          c.r->>'currency', c.r->>'state', nullif(btrim(c.r->>'reason'), ''), relay.income_time(c.r->>'ordered_at'), relay.income_time(c.r->>'completed_at'), v_at)
        on conflict (source, order_no, line) where kind <> 'clawback' do update set code = excluded.code, bought = excluded.bought, same_item = excluded.same_item, order_amount = excluded.order_amount, amount = excluded.amount,
          voided = case when excluded.reason is not null then coalesce(excluded.voided, t.voided, nullif(t.amount, 0)) end, state = excluded.state, reason = excluded.reason, ordered_at = excluded.ordered_at,
          completed_at = excluded.completed_at, reported_at = excluded.reported_at, updated_at = clock_timestamp();
    elsif c.verdict = 'clawback' then
      insert into relay.income_entries (kind, source, order_no, line, of_id, code, bought, same_item, amount, currency, state, reason, ordered_at, reported_at)
        values ('clawback', v_source, (c.was).order_no, (c.was).line, (c.was).id, (c.was).code, (c.was).bought, (c.was).same_item, c.back, (c.was).currency, 'paid', coalesce(nullif(btrim(c.r->>'reason'), ''), '金額被調低'), v_at, v_at);
      update relay.income_entries set reported_at = v_at where id = (c.was).id;
    elsif c.verdict = 'same' then
      update relay.income_entries set reported_at = v_at where id = (c.was).id;
    end if;
  end loop;
  v_sum := v_sum - 'problems';
  return jsonb_build_object('target', 'income/' || v_source, 'before', null, 'after', v_sum || jsonb_build_object('reported_at', v_at, 'rows', jsonb_array_length(p_args->'rows')), 'result', v_sum);
end;
$function$;

create or replace function relay.income_view(e relay.income_entries)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select to_jsonb(e) - array['voided', 'reason'] || jsonb_build_object('voided', e.voided, 'reason', e.reason,
    'product', (select jsonb_build_object('key', p.key, 'title', p.title) from relay.explore_products p where p.affiliate_code = e.code));
$function$;

create or replace function relay.income_day(p text)
 returns timestamptz
 language plpgsql
 stable
 set search_path to ''
as $function$
begin
  if p is null then
    return null;
  end if;
  if p !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  return p::date::timestamp at time zone 'Asia/Taipei';
exception when data_exception then
  raise exception using errcode = 'CNSL1', message = 'bad_request';
end;
$function$;

create or replace function relay.console_do_income_list(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_from timestamptz := relay.income_day(p_args->>'from');
  v_to timestamptz := relay.income_day(p_args->>'to') + interval '1 day';
  v_code text := (select p.affiliate_code from relay.explore_products p where p.key = p_args->>'product');
  v_skip integer;
  v_rows jsonb;
begin
  if coalesce(p_args->>'skip', '0') !~ '^[0-9]{1,6}$' or coalesce(p_args->>'state', 'paid') not in ('estimated', 'completed', 'approved', 'paid') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_skip := coalesce(p_args->>'skip', '0')::integer;
  select coalesce(jsonb_agg(x.j order by x.ordered_at desc, x.id desc), '[]') into v_rows from (
    select e.id, e.ordered_at, relay.income_view(e) as j from relay.income_entries e
      where (v_from is null or e.ordered_at >= v_from) and (v_to is null or e.ordered_at < v_to)
        and (p_args->>'state' is null or e.state = p_args->>'state') and (p_args->>'order_no' is null or e.order_no = p_args->>'order_no')
        and (p_args->>'product' is null or e.code = v_code)
        and (coalesce(p_args->>'unmatched', 'false') <> 'true' or (e.kind <> 'ad' and not exists (select 1 from relay.explore_products p where p.affiliate_code = e.code)))
      order by e.ordered_at desc, e.id desc offset v_skip limit 51) x;
  return jsonb_build_object('entries', case when jsonb_array_length(v_rows) > 50 then v_rows - 50 else v_rows end, 'has_more', jsonb_array_length(v_rows) > 50);
end;
$function$;

create or replace function relay.console_do_income_totals(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_from timestamptz := relay.income_day(p_args->>'from');
  v_to timestamptz := relay.income_day(p_args->>'to') + interval '1 day';
begin
  return (with e as (
      select x.*, p.key, p.title, to_char(x.ordered_at at time zone 'Asia/Taipei', 'YYYY-MM') as month from relay.income_entries x left join relay.explore_products p on p.affiliate_code = x.code
        where (v_from is null or x.ordered_at >= v_from) and (v_to is null or x.ordered_at < v_to)
    ), sums as (
      select case when grouping(e.key) = 0 then 'products' when grouping(e.month) = 0 then 'months' else 'totals' end as part, e.key, e.month, e.currency,
          jsonb_build_object('currency', e.currency, 'orders', count(*) filter (where e.kind = 'order' and e.reason is null), 'other_items', count(*) filter (where e.kind = 'order' and e.reason is null and e.same_item is false),
            'estimated', coalesce(sum(e.amount) filter (where e.state = 'estimated'), 0), 'completed', coalesce(sum(e.amount) filter (where e.state = 'completed'), 0),
            'approved', coalesce(sum(e.amount) filter (where e.state = 'approved'), 0), 'paid', coalesce(sum(e.amount) filter (where e.state = 'paid'), 0),
            'earned', coalesce(sum(e.amount) filter (where e.state in ('approved', 'paid')), 0), 'ads', coalesce(sum(e.amount) filter (where e.kind = 'ad' and e.state in ('approved', 'paid')), 0)) as j,
          max(e.title) as title
        from e group by grouping sets ((e.currency), (e.currency, e.month), (e.currency, e.key))
    )
    select jsonb_build_object('totals', coalesce(jsonb_agg(s.j order by s.currency) filter (where s.part = 'totals'), '[]'),
      'months', coalesce(jsonb_agg(s.j || jsonb_build_object('month', s.month) order by s.month desc, s.currency) filter (where s.part = 'months'), '[]'),
      'products', coalesce(jsonb_agg(s.j || jsonb_build_object('key', s.key, 'title', s.title) order by (s.j->>'earned')::numeric desc, s.key, s.currency) filter (where s.part = 'products'), '[]'),
      'reported', (select coalesce(jsonb_object_agg(q.source, q.at), '{}') from (select i.source, max(i.reported_at) as at from relay.income_entries i group by i.source) q))
      from sums s);
end;
$function$;

revoke all on function relay.income_time(text), relay.income_problem(jsonb), relay.income_compare(text, timestamptz, jsonb), relay.income_args(jsonb), relay.income_summary(text, timestamptz, jsonb), relay.income_view(relay.income_entries),
  relay.income_day(text), relay.console_do_income_preview(uuid, jsonb), relay.console_do_income_import(uuid, jsonb), relay.console_do_income_list(uuid, jsonb), relay.console_do_income_totals(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('income_preview', '{owner}', false),
  ('income_import', '{owner}', true),
  ('income_list', '{owner}', false),
  ('income_totals', '{owner}', false)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
