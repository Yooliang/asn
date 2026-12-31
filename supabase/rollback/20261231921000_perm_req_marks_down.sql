begin;

create or replace function public.asn_relay_perm_req_list(p_actor text, p_signed_user uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
  v_recent jsonb;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_perm_req_expire();
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'node', r.node, 'window_name', r.window_name, 'partner_id', r.partner_id, 'prompt_text', r.prompt_text, 'complete', r.complete,
      'options', r.options, 'body_hash', r.body_hash, 'expires_at', r.expires_at,
      'options_full', r.options_full, 'risk', r.risk, 'full_len', r.full_len,
      'launch_id', r.launch_id, 'ask_kind', r.ask_kind)
      || case when r.login_url is null then '{}'::jsonb else jsonb_build_object('login_url', r.login_url, 'req_pub', r.req_pub) end
      || case when r.reading is null then '{}'::jsonb else jsonb_build_object('reading', r.reading) end order by r.created_at), '[]'::jsonb)
    into v_out
    from relay.perm_requests r
    where r.status = 'pending' and r.expires_at > now() and public.asn_user_owns_node(p_signed_user, r.node)
      and (r.ask_kind is null or relay.ask_show_ok(p_actor, r.ask_kind));
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'detail', r.detail)), '[]'::jsonb)
    into v_recent
    from relay.perm_requests r
    where r.decided_by = p_signed_user and r.decided_at > now() - interval '5 minutes';
  return jsonb_build_object('requests', v_out, 'recent', v_recent);
end;
$function$;

revoke all on function public.asn_relay_perm_req_list(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_list(text, uuid) to service_role;
drop function if exists public.asn_relay_perm_req_marks(text, uuid, text, jsonb);
drop trigger if exists perm_marks_clear on relay.perm_requests;
drop function if exists relay.perm_marks_clear();
alter table relay.perm_requests drop constraint if exists perm_requests_marks_check;
alter table relay.perm_requests drop column if exists marks;

commit;
