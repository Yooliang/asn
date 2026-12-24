begin;

create table if not exists relay.explore_income (
  id bigint generated always as identity primary key,
  source text not null check (source ~ '^[a-z0-9_]{1,24}$'),
  order_no text not null check (char_length(order_no) between 1 and 64),
  line text not null default '' check (char_length(line) <= 64),
  seq integer not null default 0 check (seq >= 0),
  code text check (code ~ '^[a-z0-9]{1,24}$'),
  bought text,
  amount numeric not null,
  commission numeric not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  ordered_at timestamptz not null,
  completed_at timestamptz,
  status text not null check (status in ('estimated', 'completed', 'approved', 'paid', 'cancelled')),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, order_no, line, seq),
  check (seq > 0 or (amount >= 0 and commission >= 0)),
  check (seq = 0 or status = 'paid'),
  check (status <> 'cancelled' or (amount = 0 and commission = 0))
);
create index if not exists explore_income_code_idx on relay.explore_income (code, ordered_at);
create index if not exists explore_income_ordered_idx on relay.explore_income (ordered_at);
alter table relay.explore_income enable row level security;
revoke all on relay.explore_income from public, anon, authenticated, service_role;

create or replace function relay.explore_income_when(p_text text)
 returns timestamptz
 language plpgsql
 immutable
 set search_path to ''
as $function$
begin
  if p_text !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$' then
    return null;
  end if;
  return p_text::timestamptz;
exception when datetime_field_overflow or invalid_datetime_format then
  return null;
end;
$function$;

create or replace function relay.explore_income_rows(p_rows jsonb)
 returns table (n bigint, order_no text, line text, code text, bought text, amount numeric, commission numeric, currency text, ordered_at timestamptz, completed_at timestamptz, status text, reason text)
 language plpgsql
 set search_path to ''
as $function$
declare
  r record;
  e jsonb;
  v_seen text[] := '{}';
  v_id text;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 2000 then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  for r in select x.value, x.ordinality from jsonb_array_elements(p_rows) with ordinality x order by x.ordinality loop
    e := r.value;
    if jsonb_typeof(e) <> 'object'
       or exists (select 1 from jsonb_object_keys(e) k where k not in ('order_no', 'line', 'code', 'bought', 'amount', 'commission', 'currency', 'ordered_at', 'completed_at', 'status', 'reason'))
       or exists (select 1 from jsonb_each(e) f where f.key not in ('amount', 'commission') and jsonb_typeof(f.value) not in ('string', 'null'))
       or coalesce(jsonb_typeof(e->'amount'), '') <> 'number' or coalesce(jsonb_typeof(e->'commission'), '') <> 'number'
       or char_length(coalesce(e->>'order_no', '')) not between 1 and 64 or char_length(coalesce(e->>'line', '')) > 64
       or coalesce(e->>'code', 'a') !~ '^[a-z0-9]{1,24}$' or char_length(coalesce(e->>'bought', '')) > 200 or char_length(coalesce(e->>'reason', '')) > 100
       or coalesce(e->>'currency', '') !~ '^[A-Z]{3}$' or coalesce(e->>'status', '') not in ('estimated', 'completed', 'approved', 'paid', 'cancelled')
       or (e->>'amount')::numeric < 0 or (e->>'commission')::numeric < 0
       or relay.explore_income_when(coalesce(e->>'ordered_at', '')) is null
       or (e->>'completed_at' is not null and relay.explore_income_when(e->>'completed_at') is null) then
      raise exception using errcode = 'CNSL1', message = 'bad_row_' || r.ordinality;
    end if;
    v_id := jsonb_build_array(e->>'order_no', coalesce(e->>'line', ''))::text;
    if v_id = any(v_seen) then
      raise exception using errcode = 'CNSL1', message = 'same_row_' || r.ordinality;
    end if;
    v_seen := v_seen || v_id;
    n := r.ordinality; order_no := e->>'order_no'; line := coalesce(e->>'line', ''); code := e->>'code'; bought := e->>'bought'; currency := e->>'currency'; status := e->>'status'; reason := e->>'reason';
    amount := case when status = 'cancelled' then 0 else (e->>'amount')::numeric end;
    commission := case when status = 'cancelled' then 0 else (e->>'commission')::numeric end;
    ordered_at := relay.explore_income_when(e->>'ordered_at'); completed_at := relay.explore_income_when(e->>'completed_at');
    return next;
  end loop;
end;
$function$;

create or replace function relay.explore_income_plan(p_source text, p_rows jsonb)
 returns table (n bigint, did text, order_no text, line text, seq integer, code text, bought text, amount numeric, commission numeric, currency text, ordered_at timestamptz, completed_at timestamptz, status text, reason text)
 language sql
 set search_path to ''
as $function$
  select r.n,
      case when o.id is null then 'added'
        when o.status = 'paid' then case when r.status not in ('paid', 'cancelled') or r.commission = p.commission then 'same' else 'corrected' end
        when (o.code, o.bought, o.amount, o.commission, o.currency, o.ordered_at, o.completed_at, o.status, o.reason)
          is not distinct from (r.code, r.bought, r.amount, r.commission, r.currency, r.ordered_at, r.completed_at, r.status, r.reason) then 'same'
        else 'changed' end,
      r.order_no, r.line, case when o.status = 'paid' then p.seq + 1 else 0 end, r.code, r.bought,
      case when o.status = 'paid' then r.amount - p.amount else r.amount end, case when o.status = 'paid' then r.commission - p.commission else r.commission end,
      r.currency, r.ordered_at, r.completed_at, case when o.status = 'paid' then 'paid' else r.status end, r.reason
    from relay.explore_income_rows(p_rows) r
    left join relay.explore_income o on o.source = p_source and o.order_no = r.order_no and o.line = r.line and o.seq = 0
    left join lateral (select max(x.seq) as seq, sum(x.amount) as amount, sum(x.commission) as commission from relay.explore_income x
      where x.source = p_source and x.order_no = r.order_no and x.line = r.line) p on true;
$function$;

create or replace function relay.explore_income_brief(p_source text, p_plan jsonb)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  select jsonb_build_object('source', p_source, 'rows', count(*), 'added', count(*) filter (where e.value->>'did' = 'added'), 'changed', count(*) filter (where e.value->>'did' = 'changed'),
    'corrected', count(*) filter (where e.value->>'did' = 'corrected'), 'same', count(*) filter (where e.value->>'did' = 'same'),
    'unmatched', count(*) filter (where not exists (select 1 from relay.explore_products p where p.affiliate_code = e.value->>'code')))
    from jsonb_array_elements(p_plan) e;
$function$;

create or replace function relay.explore_income_source(p_source text)
 returns text
 language plpgsql
 stable
 set search_path to ''
as $function$
begin
  if not relay.explore_pays(p_source) then
    raise exception using errcode = 'CNSL1', message = 'bad_network';
  end if;
  return p_source;
end;
$function$;

create or replace function relay.console_do_income_check(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  select relay.explore_income_brief(s.source, coalesce((select jsonb_agg(to_jsonb(p)) from relay.explore_income_plan(s.source, p_args->'rows') p), '[]')) from (select relay.explore_income_source(p_args->>'source') as source) s;
$function$;

create or replace function relay.console_do_income_save(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_source text := relay.explore_income_source(p_args->>'source');
  v_plan jsonb;
  v_brief jsonb;
begin
  lock table relay.explore_income in share row exclusive mode;
  select coalesce(jsonb_agg(to_jsonb(p)), '[]') into v_plan from relay.explore_income_plan(v_source, p_args->'rows') p;
  insert into relay.explore_income as i (source, order_no, line, seq, code, bought, amount, commission, currency, ordered_at, completed_at, status, reason)
    select v_source, x.order_no, x.line, x.seq, x.code, x.bought, x.amount, x.commission, x.currency, x.ordered_at, x.completed_at, x.status, x.reason
      from jsonb_populate_recordset(null::relay.explore_income, (select coalesce(jsonb_agg(e.value), '[]') from jsonb_array_elements(v_plan) e where e.value->>'did' <> 'same')) x
    on conflict (source, order_no, line, seq) do update set code = excluded.code, bought = excluded.bought, amount = excluded.amount, commission = excluded.commission, currency = excluded.currency,
      ordered_at = excluded.ordered_at, completed_at = excluded.completed_at, status = excluded.status, reason = excluded.reason, updated_at = now();
  v_brief := relay.explore_income_brief(v_source, v_plan);
  return jsonb_build_object('target', 'income/' || v_source, 'before', null, 'after', v_brief, 'result', v_brief);
end;
$function$;

create or replace function relay.explore_income_between(p_args jsonb)
 returns setof relay.explore_income
 language plpgsql
 stable
 set search_path to ''
as $function$
begin
  if coalesce(p_args->>'from', '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(p_args->>'to', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or relay.explore_income_when((p_args->>'from') || 'T00:00+08:00') is null or relay.explore_income_when((p_args->>'to') || 'T00:00+08:00') is null then
    raise exception using errcode = 'CNSL1', message = 'bad_request';
  end if;
  return query select i.* from relay.explore_income i
    where i.ordered_at >= relay.explore_income_when((p_args->>'from') || 'T00:00+08:00') and i.ordered_at < relay.explore_income_when((p_args->>'to') || 'T00:00+08:00') + interval '1 day';
end;
$function$;

create or replace function relay.console_do_income_sum(p_user uuid, p_args jsonb)
 returns jsonb
 language sql
 set search_path to ''
as $function$
  with i as materialized (select x.*, p.key as product, p.title from relay.explore_income_between(p_args) x left join relay.explore_products p on p.affiliate_code = x.code),
    s as (select grouping(i.product, i.title) as whole, i.currency, i.product, i.title, count(*) filter (where i.seq = 0 and i.status <> 'cancelled') as orders,
        coalesce(sum(i.commission) filter (where i.status = 'estimated'), 0) as estimated, coalesce(sum(i.commission) filter (where i.status = 'completed'), 0) as completed,
        coalesce(sum(i.commission) filter (where i.status = 'approved'), 0) as approved, coalesce(sum(i.commission) filter (where i.status = 'paid'), 0) as paid
      from i group by grouping sets ((i.currency), (i.currency, i.product, i.title)))
  select jsonb_build_object(
    'totals', coalesce(jsonb_agg(to_jsonb(s) - array['whole', 'product', 'title'] || jsonb_build_object('earned', s.approved + s.paid) order by s.currency) filter (where s.whole > 0), '[]'),
    'products', coalesce(jsonb_agg(to_jsonb(s) - 'whole' || jsonb_build_object('earned', s.approved + s.paid) order by s.approved + s.paid desc, s.estimated + s.completed desc, s.product nulls last) filter (where s.whole = 0), '[]'))
    from s;
$function$;

create or replace function relay.console_do_income_list(p_user uuid, p_args jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_rows jsonb;
  v_total integer;
begin
  if coalesce(p_args->>'page', '0') !~ '^[0-9]{1,4}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  with hit as materialized (select x.*, p.key as product from relay.explore_income_between(p_args) x left join relay.explore_products p on p.affiliate_code = x.code
      where (p_args->>'status' is null or x.status = p_args->>'status') and (not p_args ? 'product' or p.key is not distinct from p_args->>'product'))
  select (select count(*) from hit), (select coalesce(jsonb_agg(to_jsonb(h) - array['created_at'] order by h.ordered_at desc, h.id desc), '[]')
      from (select * from hit order by ordered_at desc, id desc limit 50 offset 50 * coalesce(p_args->>'page', '0')::integer) h)
    into v_total, v_rows;
  return jsonb_build_object('total', v_total, 'entries', v_rows);
end;
$function$;

revoke all on function relay.explore_income_when(text), relay.explore_income_rows(jsonb), relay.explore_income_plan(text, jsonb), relay.explore_income_brief(text, jsonb), relay.explore_income_source(text),
  relay.explore_income_between(jsonb), relay.console_do_income_check(uuid, jsonb), relay.console_do_income_save(uuid, jsonb), relay.console_do_income_sum(uuid, jsonb), relay.console_do_income_list(uuid, jsonb)
  from public, anon, authenticated, service_role;

insert into relay.console_actions (action, roles, writes) values
  ('income_check', '{owner}', false),
  ('income_save', '{owner}', true),
  ('income_sum', '{owner}', false),
  ('income_list', '{owner}', false)
on conflict (action) do update set roles = excluded.roles, writes = excluded.writes;

commit;
