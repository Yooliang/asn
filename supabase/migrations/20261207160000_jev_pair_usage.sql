-- #2780 A：後台動作 jev_pair（問 Jev 兩段函式是不是在做同一件事）的次數表與兩個函式。
-- 1. relay.jev_pair_usage：每個節點每小時一列，記呼叫次數與判斷結果次數（只有數字，不存任何程式碼內容）。開 RLS、不給 public／anon／authenticated，只有 service role 用。
-- 2. asn_relay_jev_pair_hit(p_node, p_hourly, p_daily)：單一函式內原子地「檢查並加一」。用固定鍵的 advisory lock 串行化，
--    該節點本小時次數 >= p_hourly 回 'node_hourly'；全域今日（UTC 日）總次數 >= p_daily 回 'daily'；否則本小時次數加一並回 'ok'。三天以前的列順便清掉。
-- 3. asn_relay_jev_pair_note(p_node, p_verdict)：把本小時那列的 same_n／diff_n／unsure_n 加一；verdict 不是 same／diff 就當 unsure。
-- 結構只新增，不動既有表與函式；後台動作預設關閉（JEV_PAIR_ENABLED），所以部署順序沒有限制。
-- 回復：supabase/rollback/20261207160000_jev_pair_usage_down.sql（刪表與兩個函式；次數紀錄會一併刪除）。
begin;

create table if not exists relay.jev_pair_usage (
  node_id text not null,
  hour_bucket timestamptz not null,
  n int not null default 0,
  same_n int not null default 0,
  diff_n int not null default 0,
  unsure_n int not null default 0,
  constraint jev_pair_usage_pkey primary key (node_id, hour_bucket)
);
create index if not exists jev_pair_usage_bucket_idx on relay.jev_pair_usage (hour_bucket);
alter table relay.jev_pair_usage enable row level security;
revoke all on relay.jev_pair_usage from public, anon, authenticated;

create or replace function public.asn_relay_jev_pair_hit(p_node text, p_hourly integer, p_daily integer)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hour timestamptz := date_trunc('hour', now());
  v_day timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_node_n int;
  v_day_n bigint;
begin
  if p_node is null or p_node = '' or p_hourly is null or p_hourly < 1 or p_daily is null or p_daily < 1 then
    raise exception 'bad_argument';
  end if;
  perform pg_advisory_xact_lock(hashtext('relay.jev_pair_usage'));
  select coalesce(sum(n) filter (where node_id = p_node and hour_bucket = v_hour), 0), coalesce(sum(n), 0)
    into v_node_n, v_day_n
    from relay.jev_pair_usage where hour_bucket >= v_day;
  if v_node_n >= p_hourly then
    return 'node_hourly';
  end if;
  if v_day_n >= p_daily then
    return 'daily';
  end if;
  insert into relay.jev_pair_usage as u (node_id, hour_bucket, n) values (p_node, v_hour, 1)
    on conflict (node_id, hour_bucket) do update set n = u.n + 1;
  delete from relay.jev_pair_usage where hour_bucket < v_hour - interval '3 days';
  return 'ok';
end;
$function$;
revoke all on function public.asn_relay_jev_pair_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_jev_pair_hit(text, integer, integer) to service_role;

create or replace function public.asn_relay_jev_pair_note(p_node text, p_verdict text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hour timestamptz := date_trunc('hour', now());
begin
  update relay.jev_pair_usage set
    same_n = same_n + case when p_verdict = 'same' then 1 else 0 end,
    diff_n = diff_n + case when p_verdict = 'diff' then 1 else 0 end,
    unsure_n = unsure_n + case when p_verdict in ('same', 'diff') then 0 else 1 end
    where node_id = p_node and hour_bucket = v_hour;
end;
$function$;
revoke all on function public.asn_relay_jev_pair_note(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_jev_pair_note(text, text) to service_role;

commit;
