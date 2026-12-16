begin;

create or replace function relay.notice_feature_score(p_features jsonb, p_topic text)
 returns integer
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(p.priority, 50) + case
           when p.adjustable and (p_features -> 'notice_adjust' ->> p_topic) ~ '^-?[0-9]{1,3}$'
           then (p_features -> 'notice_adjust' ->> p_topic)::integer
           else 0 end
    from (select p_topic as topic) q
    left join relay.notice_priority p on p.topic = q.topic
$function$;
revoke all on function relay.notice_feature_score(jsonb, text) from public, anon, authenticated;

create or replace function relay.notice_score(p_node text, p_topic text)
 returns integer
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select relay.notice_feature_score(t.features, p_topic)
    from (select 1) q
    left join relay.nodes n on n.id = p_node
    left join relay.tenants t on t.id = n.tenant_id
$function$;
revoke all on function relay.notice_score(text, text) from public, anon, authenticated;

create or replace function public.asn_account_notice_prefs(p_user uuid, p_topic text default null, p_level text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_push_at constant int := 70;
  v_mute constant int := -100;
  v_t relay.tenants%rowtype;
  v_base int;
  v_adjust jsonb;
  v_items jsonb;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_topic is not null or p_level is not null then
    select * into v_t from relay.tenants where owner_user = p_user for update;
  else
    select * into v_t from relay.tenants where owner_user = p_user;
  end if;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_adjust := case when jsonb_typeof(v_t.features -> 'notice_adjust') = 'object' then v_t.features -> 'notice_adjust' else '{}'::jsonb end;

  if p_topic is not null or p_level is not null then
    select p.priority into v_base from relay.notice_priority p where p.topic = p_topic and p.adjustable;
    if v_base is null or p_level is null or p_level not in ('off', 'page', 'push') then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_adjust := v_adjust - p_topic;
    if p_level = 'off' then
      v_adjust := v_adjust || jsonb_build_object(p_topic, v_mute);
    elsif p_level = 'page' and v_base >= v_push_at then
      v_adjust := v_adjust || jsonb_build_object(p_topic, v_push_at - 1 - v_base);
    elsif p_level = 'push' and v_base < v_push_at then
      v_adjust := v_adjust || jsonb_build_object(p_topic, v_push_at - v_base);
    end if;
    v_t.features := coalesce(v_t.features, '{}'::jsonb) || jsonb_build_object('notice_adjust', v_adjust);
    update relay.tenants set features = v_t.features where id = v_t.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('topic', s.topic, 'level',
           case when s.score < 0 then 'off' when s.score >= v_push_at then 'push' else 'page' end) order by s.topic), '[]'::jsonb)
    into v_items
    from (select p.topic, relay.notice_feature_score(v_t.features, p.topic) as score from relay.notice_priority p where p.adjustable) s;
  return jsonb_build_object('items', v_items);
end;
$function$;
revoke all on function public.asn_account_notice_prefs(uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_account_notice_prefs(uuid, text, text) to service_role;

commit;
