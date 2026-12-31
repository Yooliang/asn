begin;

set local lock_timeout = '5s';

drop function if exists public.asn_relay_send_bridge_notice(text, uuid, text);

create or replace function public.asn_relay_send_bridge_notice(p_node text, p_reply_to uuid, p_body text, p_to_node text default null::text, p_to_agent text default null::text)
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
  v_box constant text := p_node || '-收發室';
  v_same boolean;
  v_reply uuid;
  v_per_mail constant int := 3;
  v_per_hour constant int := 120;
  v_push_at constant int := 70;
  v_score int;
begin
  if p_node is null or (p_reply_to is null and p_to_node is null) then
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
    where id = p_reply_to and to_node = p_node and (p_to_node is not null or created_at > now() - interval '24 hours');
  if not found and p_reply_to is not null then
    r := relay.pair_origin(p_node, p_reply_to);
  end if;
  if r.from_node is not null then
    v_reply := p_reply_to;
  elsif p_to_node is not null then
    v_reply := p_reply_to;
    r.from_node := p_to_node;
    r.from_agent := p_to_agent;
  end if;
  if r.from_node is null then
    return jsonb_build_object('error', 'no_origin');
  end if;
  if coalesce(r.kind, '') like 'notice:%' or r.from_agent = v_agent or r.from_agent = r.from_node || '-收發室' then
    return jsonb_build_object('error', 'is_notice');
  end if;
  select owner_user into v_from_owner from relay.nodes where id = r.from_node;
  v_same := coalesce(v_from_owner = v_owner and public.asn_user_owns_node(v_owner, p_node) and public.asn_user_owns_node(v_owner, r.from_node), false);
  if not v_same and p_to_node is null then
    return jsonb_build_object('error', 'cross_account');
  end if;
  v_score := relay.notice_score(p_node, 'bridge');
  if v_same and v_score < 0 then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and (kind = v_kind or (p_to_node is not null and kind is null and from_agent = v_box)) and (reply_to = p_reply_to or reply_ref = p_reply_to);
  if v_n >= v_per_mail then
    return jsonb_build_object('ok', true, 'notify', 'per_mail_limit', 'bell_topics', '[]'::jsonb);
  end if;
  select count(distinct coalesce(fanout_id, id)) into v_n from relay.messages
    where from_node = p_node and (kind = v_kind or (p_to_node is not null and kind is null and from_agent = v_box)) and created_at > now() - interval '1 hour';
  if v_n >= v_per_hour then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_name := coalesce(nullif(btrim(left(regexp_replace(coalesce(v_machine, ''), '[[:cntrl:]]', ' ', 'g'), 40)), ''), relay.device_label(p_node));
  v_body := v_name || '：' || v_text;
  v_res := public.asn_relay_send(p_node, case when v_same then v_agent else v_box end, r.from_node, nullif(r.from_agent, ''), v_body, v_reply, false, null, false);
  if v_res is null or v_res ? 'error' then
    if p_to_node is not null then
      return jsonb_build_object('error', case when v_res ->> 'error' = 'rate_limited' then 'rate_limited' else 'not_sent' end, 'send', v_res);
    end if;
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb, 'send', v_res);
  end if;
  v_id := nullif(coalesce(v_res ->> 'id', v_res ->> 'fanout_id'), '')::uuid;
  if v_id is null then
    raise exception 'asn_relay_send_bridge_notice: send result has no id';
  end if;
  update relay.messages set kind = case when v_same then v_kind end, push_due = case when v_same and v_score >= v_push_at then now() end, reply_ref = case when reply_to is null then v_reply end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  v_topics := case
    when jsonb_typeof(v_res -> 'bell_topics') = 'array' then v_res -> 'bell_topics'
    when jsonb_typeof(v_res -> 'bell_topic') = 'string' then jsonb_build_array(v_res -> 'bell_topic')
    else '[]'::jsonb end;
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', v_topics, 'fanout', v_res -> 'fanout', 'owner_mail', not v_same and v_res ? 'fanout');
end;
$function$;

revoke all on function public.asn_relay_send_bridge_notice(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_send_bridge_notice(text, uuid, text, text, text) to service_role;

commit;
