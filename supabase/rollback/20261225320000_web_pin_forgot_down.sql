begin;

create or replace function public.asn_relay_web_pin(p_user uuid, p_session uuid, p_op text, p_hash text default null, p_old text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_s relay.web_sessions%rowtype;
  v_r jsonb;
  v_nodes jsonb := '[]'::jsonb;
begin
  if p_user is null or p_session is null or p_op is null or p_op not in ('set', 'open', 'lock')
     or (p_op <> 'lock' and coalesce(p_hash, '') !~ '^[0-9a-f]{64}$') or (p_old is not null and p_old !~ '^[0-9a-f]{64}$') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));
  select * into v_s from relay.web_sessions where session_id = p_session and user_id = p_user and signed_out_at is null for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_op = 'lock' then
    return jsonb_build_object('ok', true, 'nodes', relay.web_lock_sessions(p_user, v_s.id, true)) || relay.web_pin_state(p_user, null);
  end if;
  if p_op = 'open' then
    v_r := relay.web_pin_try(p_user, p_hash);
    if v_r ? 'error' then
      return v_r;
    end if;
    update relay.web_sessions set opened_at = now(), last_seen_at = now() where id = v_s.id;
    return v_r;
  end if;
  if relay.web_pin_free(p_user) then
    return jsonb_build_object('error', 'pin_free');
  end if;
  if relay.web_pin_held(p_user) then
    if p_old is null then
      return jsonb_build_object('error', 'pin_exists');
    end if;
    v_r := relay.web_pin_try(p_user, p_old);
    if v_r ? 'error' then
      return v_r;
    end if;
    update relay.web_pins set pin_hash = p_hash, set_at = now() where user_id = p_user;
    v_nodes := relay.web_lock_sessions(p_user, v_s.id, false);
  else
    insert into relay.web_pins (user_id, pin_hash) values (p_user, p_hash);
  end if;
  update relay.web_sessions set opened_at = now(), last_seen_at = now() where id = v_s.id;
  insert into relay.account_events (user_id, event, node) values (p_user, 'web_pin_set', v_s.node_id);
  return jsonb_build_object('ok', true, 'nodes', v_nodes);
end;
$function$;
revoke all on function public.asn_relay_web_pin(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_web_pin(uuid, uuid, text, text, text) to service_role;

drop function if exists relay.web_pin_fresh();
alter table relay.web_sessions drop column if exists opened_before;

commit;
