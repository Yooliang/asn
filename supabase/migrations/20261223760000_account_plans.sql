begin;

create table if not exists relay.account_plans (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null,
  next_plan text,
  status text not null,
  period_end timestamptz not null,
  provider_sub text,
  updated_at timestamptz not null default now(),
  constraint account_plans_sub_key unique (provider_sub),
  constraint account_plans_plan_check check (char_length(btrim(plan)) between 1 and 40),
  constraint account_plans_next_check check (next_plan is null or (next_plan <> plan and char_length(btrim(next_plan)) between 1 and 40)),
  constraint account_plans_status_check check (status in ('active', 'grace', 'canceled', 'expired'))
);
alter table relay.account_plans enable row level security;
revoke all on relay.account_plans from public, anon, authenticated;

create table if not exists relay.account_payments (
  order_no text primary key,
  user_id uuid references auth.users (id) on delete set null,
  plan text not null,
  amount_twd integer not null,
  status text not null default 'pending',
  provider_trade_no text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  constraint account_payments_order_check check (order_no ~ '^[A-Za-z0-9_-]{1,64}$'),
  constraint account_payments_plan_check check (char_length(btrim(plan)) between 1 and 40),
  constraint account_payments_amount_check check (amount_twd > 0),
  constraint account_payments_status_check check (status in ('pending', 'paid', 'failed')),
  constraint account_payments_paid_check check ((status = 'paid') = (paid_at is not null))
);
create index if not exists account_payments_user_idx on relay.account_payments (user_id, created_at);
alter table relay.account_payments enable row level security;
revoke all on relay.account_payments from public, anon, authenticated;

create or replace function public.asn_account_plan(p_user uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_row relay.account_plans%rowtype;
  v_free boolean;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into v_row from relay.account_plans where user_id = p_user;
  v_free := not found or v_row.status = 'expired' or (v_row.status = 'canceled' and v_row.period_end <= now());
  return jsonb_build_object('free', v_free, 'plan', case when not v_free then v_row.plan end,
    'next_plan', case when not v_free then v_row.next_plan end,
    'status', v_row.status, 'period_end', v_row.period_end);
end;
$function$;
revoke all on function public.asn_account_plan(uuid) from public, anon, authenticated;
grant execute on function public.asn_account_plan(uuid) to service_role;

commit;
