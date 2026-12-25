begin;

create or replace function public.asn_relay_web_logout_all(p_user uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_nodes text[];
  v_topics jsonb;
  v_linked jsonb;
begin
  if p_user is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select coalesce(array_agg(node_id), array[]::text[]) into v_nodes from relay.web_sessions where user_id = p_user and signed_out_at is null;
  select coalesce(jsonb_agg(node_id order by node_id), '[]'::jsonb) into v_linked from relay.web_sessions
   where user_id = p_user and (signed_out_at is null or signed_out_at > now() - interval '35 minutes');
  update relay.web_sessions set signed_out_at = now() where user_id = p_user and signed_out_at is null;
  select coalesce(jsonb_agg(n.bell_topic), '[]'::jsonb) into v_topics from relay.nodes n where n.id = any(v_nodes);
  update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web';
  insert into relay.account_events (user_id, event, detail) values (p_user, 'web_logout_all', jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0)));
  return jsonb_build_object('count', coalesce(array_length(v_nodes, 1), 0), 'bell_topics', v_topics, 'nodes', v_linked);
end;
$function$;
revoke all on function public.asn_relay_web_logout_all(uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_web_logout_all(uuid) to service_role;

commit;
