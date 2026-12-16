begin;

create table if not exists relay.notice_priority (
  topic text primary key,
  priority integer not null check (priority between 0 and 99),
  adjustable boolean not null
);
alter table relay.notice_priority enable row level security;
revoke all on relay.notice_priority from public, anon, authenticated;

insert into relay.notice_priority (topic, priority, adjustable) values
  ('waiting', 80, false),
  ('inbox_watch', 50, true),
  ('misroute', 50, true),
  ('mux_down', 50, true),
  ('mux_blind', 50, true),
  ('app_crash', 80, true),
  ('compact', 50, true),
  ('handoff_wait', 80, true),
  ('login', 50, false),
  ('waiting_login', 80, false),
  ('account_stuck', 80, false),
  ('account_continued', 80, true),
  ('subscription', 80, false),
  ('quota', 50, true),
  ('view', 50, false),
  ('device_key', 50, false),
  ('node_mismatch', 50, false),
  ('new_device', 50, false),
  ('bridge', 50, true),
  ('forward_stuck', 80, false),
  ('outbox_bad', 50, false),
  ('web_login', 80, false)
on conflict (topic) do update set priority = excluded.priority, adjustable = excluded.adjustable;

alter table relay.messages add column if not exists push_due timestamptz;
create index if not exists messages_push_due on relay.messages (from_node) where push_due is not null;

create or replace function relay.notice_score(p_node text, p_topic text)
 returns integer
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(p.priority, 50) + case
           when p.adjustable and (t.features -> 'notice_adjust' ->> p_topic) ~ '^-?[0-9]{1,3}$'
           then (t.features -> 'notice_adjust' ->> p_topic)::integer
           else 0 end
    from (select p_topic as topic) q
    left join relay.notice_priority p on p.topic = q.topic
    left join relay.nodes n on n.id = p_node
    left join relay.tenants t on t.id = n.tenant_id
$function$;
revoke all on function relay.notice_score(text, text) from public, anon, authenticated;

create or replace function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour')
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_kind text;
  v_recent int;
  v_res jsonb;
  v_id uuid;
  v_topics jsonb := '[]'::jsonb;
  v_agent constant text := 'ASN 通知';
  v_push_at constant int := 70;
  v_score int;
begin
  if p_topic is null or p_topic !~ '^[a-z_]{1,30}$'
     or p_limit is null or p_limit < 1 or p_limit > 1000
     or p_window is null or p_window <= interval '0' or p_window > interval '7 days' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  v_kind := 'notice:' || p_topic;
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  v_score := relay.notice_score(p_node, p_topic);
  if v_score < 0 then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtext('notice:' || p_node || ':' || v_kind));
  select count(distinct coalesce(fanout_id, id)) into v_recent from relay.messages
    where from_node = p_node and kind = v_kind and created_at > now() - p_window;
  if v_recent >= p_limit then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_res := public.asn_relay_send(p_node, v_agent, public.asn_person_alias(v_owner), null, p_body, null, false, null, false);
  if v_res is null or v_res ? 'error' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb, 'send', v_res);
  end if;
  v_id := nullif(coalesce(v_res ->> 'id', v_res ->> 'fanout_id'), '')::uuid;
  if v_id is null then
    raise exception 'asn_relay_send_notice: send result has no id';
  end if;
  update relay.messages set kind = v_kind, push_due = case when v_score >= v_push_at then now() end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  v_topics := case
    when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics'
    when jsonb_typeof(v_res -> 'bell_topic') = 'string' then jsonb_build_array(v_res -> 'bell_topic')
    else '[]'::jsonb end;
  if relay.web_denied_notice(v_kind) then
    delete from relay.messages m using relay.nodes wn
      where wn.id = m.to_node and wn.kind = 'web' and m.from_node = p_node and m.kind = v_kind and (m.id = v_id or m.fanout_id = v_id);
    v_topics := coalesce((select jsonb_agg(e.t) from jsonb_array_elements_text(v_topics) as e(t)
                           where not exists (select 1 from relay.nodes wn where wn.kind = 'web' and wn.bell_topic = e.t)), '[]'::jsonb);
    v_res := v_res || jsonb_build_object('bell_topics', v_topics);
  end if;
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', v_topics, 'send', v_res);
end;
$function$;

create or replace function public.asn_relay_take_notice_push(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_push boolean;
begin
  with due as (
    select m.id, m.push_due from relay.messages m
     where m.from_node = p_node and m.push_due is not null
       for update skip locked
  ), done as (
    update relay.messages m set push_due = null from due where m.id = due.id
    returning due.push_due as at
  )
  select coalesce(bool_or(done.at > now() - interval '2 minutes'), false) into v_push from done;
  return jsonb_build_object('ok', true, 'push', v_push);
end;
$function$;
revoke all on function public.asn_relay_take_notice_push(text) from public, anon, authenticated;
grant execute on function public.asn_relay_take_notice_push(text) to service_role;

commit;
