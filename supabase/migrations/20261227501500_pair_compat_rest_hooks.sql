begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_read_sync(p_actor text, p_signed_user uuid, p_marks jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_ms numeric;
  v_good jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_reason text;
  v_sync jsonb;
begin
  if p_signed_user is null or p_actor is null
     or not exists (select 1 from relay.nodes where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_marks is null or jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for m in select * from jsonb_array_elements(p_marks) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'key'), '') <> 'string' then 'bad_key'
      when char_length(m->>'key') not between 3 and 140 then 'bad_key'
      when (m->>'key') ~ '[\u0001-\u001f\u007f]' then 'bad_key'
      when (m->>'key') ~ '^p_' and (m->>'key') !~ '^p_[0-9a-f]{20}$' then 'bad_key'
      when coalesce(jsonb_typeof(m->'at'), '') <> 'number' then 'bad_at'
      when (m->>'at')::numeric <= 0 or (m->>'at')::numeric > 4102444800000 then 'bad_at'
      else null
    end;
    if v_reason is null then
      v_good := v_good || jsonb_build_array(m);
    else
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  if (select count(*) from relay.read_marks where user_id = p_signed_user) >= 2000
     and exists (select 1 from jsonb_array_elements(v_good) e
                 where not exists (select 1 from relay.read_marks r where r.user_id = p_signed_user and r.key = e->>'key')) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  for m in select * from jsonb_array_elements(v_good) loop
    v_ms := (m->>'at')::numeric;
    insert into relay.read_marks (user_id, key, read_at)
      values (p_signed_user, m->>'key', least(to_timestamp(v_ms / 1000.0), now() + interval '5 minutes'))
      on conflict (user_id, key) do update
        set read_at = greatest(relay.read_marks.read_at, excluded.read_at),
            updated_at = case when excluded.read_at > relay.read_marks.read_at then now() else relay.read_marks.updated_at end;
  end loop;
  v_sync := relay.pair_take_marks(p_signed_user, p_actor, v_good);
  delete from relay.read_marks where user_id = p_signed_user and updated_at < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'marks', relay.pair_marks(p_signed_user, coalesce((
    select jsonb_object_agg(key, floor(extract(epoch from read_at) * 1000)::bigint) from relay.read_marks where user_id = p_signed_user
  ), '{}'::jsonb))) || v_sync
  || case when jsonb_array_length(v_reasons) > 0
       then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
       else '{}'::jsonb end;
end;
$function$;

create or replace function public.asn_relay_inbox_quota_line(p_node text)
 returns text
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_line text;
begin
  begin
  select string_agg(
           case d.st
             when 'exhausted' then '用完（' || case d.wn when 'five_hour' then '5 小時額度' when 'weekly' then '每週額度' else '額度' end
                                 || '，' || to_char(d.rs::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI') || ' 重置）'
             when 'stale' then '查不到最新資料（上次讀取 ' || to_char(d.ra::timestamptz at time zone 'Asia/Taipei', 'MM/DD HH24:MI') || '）'
             when 'ok' then '正常'
             else '查不到'
           end, '、'
           order by case d.st when 'exhausted' then 0 when 'stale' then 1 when 'unknown' then 2 else 3 end, d.rs, d.ra)
    into v_line
    from (
      select distinct j->>'state' as st, j->>'window' as wn, j->>'resets_at' as rs, j->>'read_at' as ra
        from (
          select public.asn_relay_partner_quota(m.to_partner_id) as j
            from (select distinct w.to_partner_id from relay.mail_waiting(p_node) w
                   where w.created_at <= now() - interval '15 minutes' and w.to_partner_id is not null
                     and (exists (select 1 from relay.messages k where k.to_partner_id = w.to_partner_id and k.acked_at > now() - interval '7 days')
                       or relay.pair_last_ack(p_node, w.to_agent) is not null)) m
        ) q
    ) d;
  return '額度：' || coalesce(v_line, '查不到');
  exception when others then
    raise warning 'inbox_quota_line: node % failed: %', p_node, sqlerrm;
    return '額度：查不到';
  end;
end;
$function$;

create or replace function public.asn_relay_send_bridge_notice(p_node text, p_reply_to uuid, p_body text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r relay.messages%rowtype;
  v_owner uuid;
  v_from_owner uuid;
  v_machine text;
  v_name text;
  v_text text;
  v_body text;
  v_n int;
  v_res jsonb;
  v_id uuid;
  v_topics jsonb := '[]'::jsonb;
  v_kind constant text := 'notice:bridge';
  v_agent constant text := 'ASN 通知';
  v_per_mail constant int := 3;
  v_per_hour constant int := 120;
  v_push_at constant int := 70;
  v_score int;
begin
  if p_node is null or p_reply_to is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_text := regexp_replace(coalesce(p_body, ''), '[\x01-\x08\x0b-\x1f\x7f]', '', 'g');
  if char_length(btrim(v_text)) < 1 or char_length(v_text) > 19936 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  select owner_user, nullif(btrim(name), '') into v_owner, v_machine from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform pg_advisory_xact_lock(hashtext('notice:' || p_node || ':' || v_kind));
  select * into r from relay.messages
    where id = p_reply_to and to_node = p_node and created_at > now() - interval '24 hours';
  if not found then
    r := relay.pair_origin(p_node, p_reply_to);
  end if;
  if r.from_node is null then
    return jsonb_build_object('error', 'no_origin');
  end if;
  if coalesce(r.kind, '') like 'notice:%' or r.from_agent = v_agent then
    return jsonb_build_object('error', 'is_notice');
  end if;
  select owner_user into v_from_owner from relay.nodes where id = r.from_node;
  if v_owner is null or v_from_owner is null or v_from_owner <> v_owner
     or not public.asn_user_owns_node(v_owner, p_node) or not public.asn_user_owns_node(v_owner, r.from_node) then
    return jsonb_build_object('error', 'cross_account');
  end if;
  v_score := relay.notice_score(p_node, 'bridge');
  if v_score < 0 then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and kind = v_kind and (reply_to = p_reply_to or reply_ref = p_reply_to);
  if v_n >= v_per_mail then
    return jsonb_build_object('ok', true, 'notify', 'per_mail_limit', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and kind = v_kind and created_at > now() - interval '1 hour';
  if v_n >= v_per_hour then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_name := coalesce(nullif(btrim(left(regexp_replace(coalesce(v_machine, ''), '[[:cntrl:]]', ' ', 'g'), 40)), ''), relay.device_label(p_node));
  v_body := v_name || '：' || v_text;
  v_res := public.asn_relay_send(p_node, v_agent, r.from_node, nullif(r.from_agent, ''), v_body, p_reply_to, false, null, false);
  if v_res is null or v_res ? 'error' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb, 'send', v_res);
  end if;
  v_id := nullif(coalesce(v_res ->> 'id', v_res ->> 'fanout_id'), '')::uuid;
  if v_id is null then
    raise exception 'asn_relay_send_bridge_notice: send result has no id';
  end if;
  update relay.messages set kind = v_kind, push_due = case when v_score >= v_push_at then now() end, reply_ref = case when reply_to is null then p_reply_to end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  v_topics := case
    when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics'
    when jsonb_typeof(v_res -> 'bell_topic') = 'string' then jsonb_build_array(v_res -> 'bell_topic')
    else '[]'::jsonb end;
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', v_topics, 'fanout', v_res -> 'fanout');
end;
$function$;

commit;
