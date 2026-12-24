begin;

delete from relay.console_actions where action in ('income_ad_save', 'income_ad_delete');
drop function if exists relay.console_do_income_ad_delete(uuid, jsonb);
drop function if exists relay.console_do_income_ad_save(uuid, jsonb);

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
revoke all on function relay.console_do_income_totals(uuid, jsonb) from public, anon, authenticated, service_role;

drop function if exists relay.income_parts(date, date);
drop function if exists relay.income_share(numeric, date, date, date);
drop function if exists relay.income_date(jsonb);

commit;
