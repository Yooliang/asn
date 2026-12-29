begin;

insert into relay.notice_priority (topic, priority, adjustable) values ('line_push_quota', 50, true)
on conflict (topic) do update set priority = excluded.priority, adjustable = excluded.adjustable;

create table if not exists relay.line_push_quota (
  id boolean primary key default true,
  hit_at timestamptz,
  tried_at timestamptz,
  constraint line_push_quota_one check (id)
);
alter table relay.line_push_quota enable row level security;
revoke all on relay.line_push_quota from public, anon, authenticated;
insert into relay.line_push_quota (id) values (true) on conflict (id) do nothing;

create table if not exists relay.line_push_quota_told (
  user_id uuid not null references auth.users (id) on delete cascade,
  month date not null,
  told_at timestamptz not null default now(),
  constraint line_push_quota_told_pkey primary key (user_id, month)
);
alter table relay.line_push_quota_told enable row level security;
revoke all on relay.line_push_quota_told from public, anon, authenticated;

create or replace function relay.line_push_month(p_at timestamptz)
 returns date
 language sql
 immutable
 set search_path to ''
as $function$
  select date_trunc('month', p_at at time zone 'Asia/Taipei')::date
$function$;
revoke all on function relay.line_push_month(timestamptz) from public, anon, authenticated;

create or replace function public.asn_relay_line_push_gate()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  q record;
begin
  select hit_at, tried_at into q from relay.line_push_quota where id;
  if q.hit_at is null then
    return jsonb_build_object('try_now', true, 'limited', false);
  end if;
  select hit_at, tried_at into q from relay.line_push_quota where id for update;
  if q.hit_at is null then
    return jsonb_build_object('try_now', true, 'limited', false);
  end if;
  if relay.line_push_month(q.hit_at) < relay.line_push_month(now()) then
    update relay.line_push_quota set hit_at = null, tried_at = null where id;
    return jsonb_build_object('try_now', true, 'limited', false);
  end if;
  if q.tried_at is not null and q.tried_at > now() - interval '1 hour' then
    return jsonb_build_object('try_now', false, 'limited', true);
  end if;
  update relay.line_push_quota set tried_at = now() where id;
  return jsonb_build_object('try_now', true, 'limited', true);
end;
$function$;

create or replace function public.asn_relay_line_push_quota(p_room text, p_state text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_now_month date := relay.line_push_month(now());
  v_hit timestamptz;
  v_owner uuid;
  v_node text;
  v_new boolean;
  v_res jsonb;
begin
  if p_room is null or p_state is null or p_state not in ('hit', 'paused', 'clear') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_state = 'clear' then
    update relay.line_push_quota set hit_at = null, tried_at = null where id and hit_at is not null;
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  if p_state = 'hit' then
    update relay.line_push_quota as q
       set hit_at = now(), tried_at = coalesce(q.tried_at, now())
     where q.id and (q.hit_at is null or relay.line_push_month(q.hit_at) < v_now_month);
  end if;
  select hit_at into v_hit from relay.line_push_quota where id;
  if v_hit is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_owner := relay.room_host(p_room);
  if v_owner is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  select n.id into v_node from relay.nodes n
   where n.owner_user = v_owner and n.status = 'active' and public.asn_user_owns_node(v_owner, n.id)
   order by n.kind is not distinct from 'web', n.last_seen_at desc nulls last, n.id limit 1;
  if v_node is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  insert into relay.line_push_quota_told (user_id, month) values (v_owner, v_now_month)
    on conflict (user_id, month) do nothing
    returning true into v_new;
  if v_new is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  delete from relay.line_push_quota_told where month < v_now_month - interval '2 months';
  v_res := coalesce(public.asn_relay_send_notice(v_node, 'line_push_quota',
    '這個月的 LINE 提醒用完了' || E'\n'
    || '你群組裡用 LINE 加入的成員，有新回覆時暫時收不到 LINE 提醒，可以改用別的方式告訴他們。' || E'\n'
    || 'LINE 的免費則數重置後會自己恢復。'), '{}'::jsonb);
  if v_res ->> 'notify' is distinct from 'sent' and v_res ->> 'notify' is distinct from 'skipped' then
    delete from relay.line_push_quota_told where user_id = v_owner and month = v_now_month;
  end if;
  return v_res || jsonb_build_object('node', v_node);
end;
$function$;

revoke all on function public.asn_relay_line_push_gate() from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_gate() to service_role;
revoke all on function public.asn_relay_line_push_quota(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_quota(text, text) to service_role;

commit;
