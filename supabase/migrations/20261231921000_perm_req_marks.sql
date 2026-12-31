begin;

alter table relay.perm_requests add column if not exists marks jsonb;
alter table relay.perm_requests drop constraint if exists perm_requests_marks_check;
alter table relay.perm_requests add constraint perm_requests_marks_check check (
  marks is null or (status = 'pending' and jsonb_typeof(marks) = 'object' and octet_length(marks::text) <= 8000)
);

create or replace function relay.perm_marks_clear()
 returns trigger language plpgsql set search_path to ''
as $function$
begin
  new.marks := null;
  return new;
end;
$function$;

drop trigger if exists perm_marks_clear on relay.perm_requests;
create trigger perm_marks_clear before update on relay.perm_requests
  for each row when (new.status <> 'pending' and new.marks is not null) execute function relay.perm_marks_clear();

create or replace function public.asn_relay_perm_req_marks(p_node text, p_id uuid, p_hash text, p_marks jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_n int;
begin
  if p_node is null or p_id is null or p_hash is null or p_marks is null or jsonb_typeof(p_marks) <> 'object' or octet_length(p_marks::text) > 8000 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.perm_requests set marks = p_marks
    where id = p_id and node = p_node and body_hash = p_hash and status = 'pending' and expires_at > now() and ask_kind is distinct from 'login_code';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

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
      || case when r.reading is null then '{}'::jsonb else jsonb_build_object('reading', r.reading) end
      || case when r.marks is null then '{}'::jsonb else jsonb_build_object('options_typed', r.marks->'typed', 'tells_after', r.marks->'tells') end order by r.created_at), '[]'::jsonb)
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

revoke all on function relay.perm_marks_clear() from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_marks(text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_list(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_marks(text, uuid, text, jsonb) to service_role;
grant execute on function public.asn_relay_perm_req_list(text, uuid) to service_role;

commit;
