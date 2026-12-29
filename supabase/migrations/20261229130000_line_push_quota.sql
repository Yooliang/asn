begin;

insert into relay.notice_priority (topic, priority, adjustable) values ('line_push_quota', 50, true)
on conflict (topic) do update set priority = excluded.priority, adjustable = excluded.adjustable;

create index if not exists line_push_log_quota_at_idx on relay.line_push_log (at) where result = 'quota';

create or replace function relay.line_push_month_start()
 returns timestamptz
 language sql
 stable
 set search_path to ''
as $function$
  select date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei'
$function$;
revoke all on function relay.line_push_month_start() from public, anon, authenticated;

create or replace function relay.line_push_limited()
 returns timestamptz
 language sql
 stable
 set search_path to ''
as $function$
  select h.at from (
    select max(l.at) as at from relay.line_push_log l
     where l.result = 'quota' and l.error = 'monthly_limit' and l.at >= relay.line_push_month_start()
  ) h
  where h.at is not null
    and not exists (select 1 from relay.line_push_log s where s.result = 'sent' and s.at > h.at)
$function$;
revoke all on function relay.line_push_limited() from public, anon, authenticated;

create or replace function public.asn_relay_line_push_gate()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hit timestamptz := relay.line_push_limited();
  v_tried timestamptz;
begin
  if v_hit is null then
    return jsonb_build_object('try_now', true, 'limited', false);
  end if;
  select max(l.at) into v_tried from relay.line_push_log l
   where l.at >= v_hit and l.result in ('sent', 'failed', 'quota') and l.error is distinct from 'paused';
  if v_tried > now() - interval '1 hour' then
    return jsonb_build_object('try_now', false, 'limited', true);
  end if;
  return jsonb_build_object('try_now', true, 'limited', true);
end;
$function$;

create or replace function public.asn_relay_line_push_quota(p_room text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_node text;
begin
  if p_room is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if relay.line_push_limited() is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  v_owner := relay.room_host(p_room);
  if v_owner is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('asn_line_push_quota:' || v_owner::text, 0));
  if exists (
    select 1 from relay.messages m join relay.nodes n on n.id = m.from_node
     where n.owner_user = v_owner and m.kind = 'notice:line_push_quota' and m.created_at >= relay.line_push_month_start()
  ) then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  select n.id into v_node from relay.nodes n
   where n.owner_user = v_owner and n.status = 'active' and public.asn_user_owns_node(v_owner, n.id)
   order by n.kind is not distinct from 'web', n.last_seen_at desc nulls last, n.id limit 1;
  if v_node is null then
    return jsonb_build_object('ok', true, 'notify', 'skipped');
  end if;
  return coalesce(public.asn_relay_send_notice(v_node, 'line_push_quota',
    '這個月的 LINE 提醒用完了' || E'\n'
    || '你群組裡用 LINE 加入的成員，有新回覆時暫時收不到 LINE 提醒，可以改用別的方式告訴他們。' || E'\n'
    || 'LINE 的免費則數重置後會自己恢復。'), '{}'::jsonb) || jsonb_build_object('node', v_node);
end;
$function$;

revoke all on function public.asn_relay_line_push_gate() from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_gate() to service_role;
revoke all on function public.asn_relay_line_push_quota(text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_quota(text) to service_role;

commit;
