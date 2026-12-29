begin;

create or replace function public.asn_relay_resume_waiting(p_node text, p_signed_user uuid default null)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with me as (
    select p_node as node, case when public.asn_user_owns_node(p_signed_user, p_node) then p_signed_user end as person
  )
  select jsonb_build_object(
    'launch', exists (select 1 from relay.launches l
                       where l.node = me.node and ((l.status = 'pending' and l.created_at > now() - interval '2 minutes')
                          or (l.status = 'taken' and l.again and l.cancel_status is null) or l.cancel_status = 'pending'
                          or (l.cancel_status = 'taken' and l.cancel_taken_at <= now() - interval '2 minutes'))),
    'partner_op', exists (select 1 from relay.partner_ops o
                           where o.node = me.node and ((o.status = 'pending' and o.created_at > now() - interval '2 minutes')
                              or (o.status = 'taken' and o.again))),
    'acct_switch', exists (select 1 from relay.account_switches s
                            where s.node = me.node and ((s.status = 'pending' and s.created_at > now() - interval '3 minutes')
                               or (s.status = 'taken' and s.taken_at > now() - interval '10 minutes'))),
    'secret_req', exists (select 1 from relay.secret_requests r
                           where r.owner_user = me.person and r.status = 'pending' and r.expires_at > now()
                             and public.asn_user_owns_node(me.person, r.requester_node)
                             and (r.target_node is null or r.target_node = me.node)),
    'term_req', exists (select 1 from relay.term_requests t
                         where t.expires_at > now()
                           and ((t.status = 'approved' and t.node = me.node)
                             or (t.status = 'pending' and me.person is not null and public.asn_user_owns_node(me.person, t.node)))),
    'view_req', exists (select 1 from relay.term_views v
                         join relay.nodes n on n.id = v.from_node
                         join relay.device_keys k on k.node = v.from_node
                         where v.to_node = me.node and v.status = 'requested' and v.expires_at > now()
                           and (n.kind is distinct from 'web' or relay.web_view_version_ok(me.node))),
    'perm_req', exists (select 1 from relay.perm_requests r
                         where r.status = 'pending' and r.expires_at > now() and me.person is not null
                           and public.asn_user_owns_node(me.person, r.node)
                           and (r.ask_kind is null or relay.ask_show_ok(me.node, r.ask_kind))))
  from me;
$function$;

create or replace function public.asn_relay_roster_keep(p_node text, p_names jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_names text[];
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and (can_invite or can_roster)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_names is null or jsonb_typeof(p_names) <> 'array' or jsonb_array_length(p_names) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_names from jsonb_array_elements_text(p_names) as t(x);
  if v_names is distinct from (select coalesce(array_agg(r.name order by r.name), '{}') from relay.roster r where r.node = p_node) then
    return jsonb_build_object('kept', false);
  end if;
  update relay.roster set seen_at = now() where node = p_node;
  update relay.reports set updated_at = now() where node = p_node and kind = 'roster';
  return jsonb_build_object('kept', true);
end;
$function$;

revoke all on function public.asn_relay_resume_waiting(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_resume_waiting(text, uuid) to service_role;
revoke all on function public.asn_relay_roster_keep(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_roster_keep(text, jsonb) to service_role;

commit;
