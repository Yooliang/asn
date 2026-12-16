begin;

drop function if exists public.asn_account_notice_prefs(uuid, text, text);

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

drop function if exists relay.notice_feature_score(jsonb, text);

commit;
