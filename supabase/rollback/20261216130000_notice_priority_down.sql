begin;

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
  update relay.messages set kind = v_kind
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

drop function if exists public.asn_relay_take_notice_push(text);
drop function if exists relay.notice_score(text, text);
drop index if exists relay.messages_push_due;
alter table relay.messages drop column if exists push_due;
drop table if exists relay.notice_priority;

commit;
