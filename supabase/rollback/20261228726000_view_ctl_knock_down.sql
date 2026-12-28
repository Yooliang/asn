begin;

create or replace function public.asn_relay_term_view_report(p_actor text, p_signed_user uuid, p_id uuid, p_state text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare r relay.term_views%rowtype;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_id is null or (p_state is not null and p_state not in ('watching', 'paused', 'ended')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform public.asn_relay_term_view_expire();
  select * into r from relay.term_views where id = p_id and from_node = p_actor for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if r.status <> 'ended' and p_state = 'ended' then
    update relay.term_views
      set status = 'ended', end_reason = 'viewer_ended', ended_at = now(), topic = null, d_eph_pub = null, d_sig = null, t_eph_pub = null, t_sig = null
      where id = r.id
      returning * into r;
  elsif r.status in ('accepted', 'watching', 'paused') and p_state in ('watching', 'paused') then
    update relay.term_views set status = p_state, viewer_seen_at = now() where id = r.id returning * into r;
  elsif r.status in ('accepted', 'watching', 'paused') and p_state is null then
    update relay.term_views set viewer_seen_at = now() where id = r.id returning * into r;
  end if;
  return jsonb_build_object('status', r.status, 'end_reason', r.end_reason, 't_eph_pub', r.t_eph_pub, 't_sig', r.t_sig, 'expires_s', extract(epoch from r.expires_at)::bigint);
end;
$function$;
revoke all on function public.asn_relay_term_view_report(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_report(text, uuid, uuid, text) to service_role;

commit;
