begin;

update relay.perm_requests set status = case when status in ('pending', 'decided', 'taken') then 'cancelled' else status end,
  detail = case when status in ('pending', 'decided', 'taken') then coalesce(detail, '回復版本，提示已取消') else detail end,
  prompt_text = null, options = null, options_full = null, risk = null, login_url = null, req_pub = null, reply_cipher = null, ask_kind = null
  where ask_kind = 'login_code';

drop function if exists public.asn_relay_perm_req_reply(text, uuid, uuid, text, text);
drop function if exists public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text, text, text);

alter table relay.perm_requests drop constraint if exists perm_requests_ask_kind_check;
alter table relay.perm_requests add constraint perm_requests_ask_kind_check check (ask_kind is null or ask_kind in ('window', 'login'));

create or replace function public.asn_relay_perm_req_expire()
 returns void language plpgsql security definer set search_path to ''
as $function$
begin
  update relay.perm_requests set status = 'expired', prompt_text = null, options = null, options_full = null, risk = null, detail = coalesce(detail, '逾時沒有處理')
    where status in ('pending', 'decided', 'taken') and expires_at <= now();
  delete from relay.perm_requests where created_at < now() - interval '1 day';
end;
$function$;

create or replace function public.asn_relay_perm_req_create(p_node text, p_window_name text, p_prompt_text text, p_complete boolean, p_options jsonb, p_hash text,
  p_options_full jsonb, p_risk jsonb, p_full_len integer, p_partner_id text default null, p_launch_id text default null, p_ask_kind text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_t uuid;
  v_owner uuid;
  v_topics jsonb;
  v_id uuid;
  v_exp timestamptz;
  v_opts jsonb := '[]'::jsonb;
  v_full jsonb := null;
  v_risk jsonb := null;
  v_codes jsonb := '[]'::jsonb;
  v_uncertain boolean := false;
  v_seen int[] := '{}';
  v_o jsonb;
  v_c jsonb;
  v_kind text;
  c_known constant text[] := array['delete_recursive','git_destructive','disk_system','remote_exec','secret_path','privilege','db_destructive','outside_cwd'];
  v_name text := p_window_name;
  v_pid text;
  v_launch uuid := null;
begin
  if jsonb_typeof(p_options_full) = 'null' then
    p_options_full := null;
  end if;
  if jsonb_typeof(p_risk) = 'null' then
    p_risk := null;
  end if;
  select tenant_id, owner_user into v_t, v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_ask_kind is not null and p_ask_kind not in ('window', 'login') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_partner_id is not null then
    if p_partner_id !~ '^p_[0-9a-f]{20}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_name := relay.partner_name_on(p_node, p_partner_id);
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  if v_name is null or char_length(v_name) not between 1 and 64 or v_name ~ '[[:cntrl:]]'
     or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
     or p_prompt_text is null or char_length(btrim(p_prompt_text)) = 0 or char_length(p_prompt_text) > 16000
     or p_options is null or jsonb_typeof(p_options) <> 'array' or jsonb_array_length(p_options) > 9
     or (p_full_len is not null and p_full_len not between 0 and 10000000) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_o in select * from jsonb_array_elements(p_options) loop
    if jsonb_typeof(v_o) is distinct from 'object' or jsonb_typeof(v_o->'n') is distinct from 'number' or (v_o->>'n') !~ '^[1-9]$'
       or jsonb_typeof(v_o->'label') is distinct from 'string' or char_length(btrim(v_o->>'label')) = 0 then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_opts := v_opts || jsonb_build_array(jsonb_build_object('n', (v_o->>'n')::int, 'label', left(regexp_replace(v_o->>'label', '[[:cntrl:]]', ' ', 'g'), 200)));
  end loop;
  if p_options_full is not null then
    if jsonb_typeof(p_options_full) <> 'array' or jsonb_array_length(p_options_full) = 0 or jsonb_array_length(p_options_full) > 9 then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_full := '[]'::jsonb;
    for v_o in select * from jsonb_array_elements(p_options_full) loop
      if jsonb_typeof(v_o) is distinct from 'object' or jsonb_typeof(v_o->'n') is distinct from 'number' or (v_o->>'n') !~ '^[1-9]$'
         or jsonb_typeof(v_o->'label') is distinct from 'string' or char_length(btrim(v_o->>'label')) = 0
         or (v_o->>'n')::int = any (v_seen) then
        return jsonb_build_object('error', 'bad_request');
      end if;
      v_seen := v_seen || (v_o->>'n')::int;
      v_kind := case when v_o->>'kind' in ('allow_once', 'allow_always', 'deny', 'other') then v_o->>'kind' else 'allow_always' end;
      v_full := v_full || jsonb_build_array(jsonb_build_object('n', (v_o->>'n')::int, 'label', left(regexp_replace(v_o->>'label', '[[:cntrl:]]', ' ', 'g'), 200), 'kind', v_kind));
    end loop;
    if exists (select 1 from jsonb_array_elements(v_opts) o where not ((o->>'n')::int = any (v_seen))) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if p_risk is not null and jsonb_typeof(p_risk) = 'object' then
      v_uncertain := coalesce(jsonb_typeof(p_risk->'uncertain') = 'boolean' and (p_risk->>'uncertain')::boolean, false);
      if jsonb_typeof(p_risk->'codes') = 'array' then
        for v_c in select * from jsonb_array_elements(p_risk->'codes') loop
          if jsonb_typeof(v_c) = 'string' and (v_c #>> '{}') = any (c_known) then
            if not v_codes @> jsonb_build_array(v_c #>> '{}') and jsonb_array_length(v_codes) < 8 then
              v_codes := v_codes || jsonb_build_array(v_c #>> '{}');
            end if;
          else
            v_uncertain := true;
          end if;
        end loop;
      elsif p_risk ? 'codes' then
        v_uncertain := true;
      end if;
    else
      v_uncertain := true;
    end if;
    v_risk := jsonb_build_object('codes', v_codes, 'uncertain', v_uncertain);
  end if;
  if p_ask_kind is not null then
    if not relay.node_cap_fresh(p_node, 'ask_serve') then
      return jsonb_build_object('error', 'unsupported');
    end if;
    if not exists (select 1 from relay.nodes n where n.owner_user = v_owner and n.status = 'active' and n.id <> p_node and relay.node_cap_fresh(n.id, 'ask_show')) then
      return jsonb_build_object('error', 'no_viewer');
    end if;
  end if;
  if p_launch_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select l.id into v_launch from relay.launches l where l.id = p_launch_id::uuid and l.node = p_node;
  end if;
  perform public.asn_relay_perm_req_expire();
  if exists (select 1 from relay.perm_requests where node = p_node and (window_name = v_name or partner_id = p_partner_id or (v_launch is not null and launch_id = v_launch)) and status in ('pending', 'decided', 'taken')) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.perm_requests where node = p_node and created_at > now() - interval '1 hour') >= 60 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_pid := coalesce(p_partner_id, relay.partner_resolve(p_node, v_name, true));
  if relay.partner_name_on(p_node, v_pid) is null then
    v_pid := null;
  end if;
  insert into relay.perm_requests (tenant_id, node, window_name, prompt_text, complete, options, body_hash, options_full, risk, full_len, partner_id, launch_id, ask_kind)
    values (v_t, p_node, v_name, p_prompt_text, coalesce(p_complete, false), v_opts, p_hash, v_full, v_risk, case when v_full is null then null else p_full_len end, v_pid, v_launch, p_ask_kind)
    returning id, expires_at into v_id, v_exp;
  select coalesce(jsonb_agg(n.bell_topic), '[]'::jsonb) into v_topics
    from relay.nodes n where n.owner_user = v_owner and n.status = 'active' and n.id <> p_node and n.bell_topic is not null and coalesce(n.kind, '') <> 'web'
      and (p_ask_kind is null or relay.node_cap_fresh(n.id, 'ask_show'));
  return jsonb_build_object('id', v_id, 'expires_at', v_exp, 'bell_topics', v_topics, 'gated', p_ask_kind is not null);
end;
$function$;

create or replace function public.asn_relay_perm_req_list(p_actor text, p_signed_user uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
  v_recent jsonb;
  v_show boolean;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_perm_req_expire();
  v_show := relay.node_cap_fresh(p_actor, 'ask_show');
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'node', r.node, 'window_name', r.window_name, 'partner_id', r.partner_id, 'prompt_text', r.prompt_text, 'complete', r.complete,
      'options', r.options, 'body_hash', r.body_hash, 'expires_at', r.expires_at,
      'options_full', r.options_full, 'risk', r.risk, 'full_len', r.full_len,
      'launch_id', r.launch_id, 'ask_kind', r.ask_kind) order by r.created_at), '[]'::jsonb)
    into v_out
    from relay.perm_requests r
    where r.status = 'pending' and r.expires_at > now() and public.asn_user_owns_node(p_signed_user, r.node)
      and (r.ask_kind is null or v_show);
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'detail', r.detail)), '[]'::jsonb)
    into v_recent
    from relay.perm_requests r
    where r.decided_by = p_signed_user and r.decided_at > now() - interval '5 minutes';
  return jsonb_build_object('requests', v_out, 'recent', v_recent);
end;
$function$;

create or replace function public.asn_relay_perm_req_take(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_ok jsonb;
  v_closed jsonb;
begin
  perform public.asn_relay_perm_req_expire();
  with t as (
    update relay.perm_requests set status = 'taken' where node = p_node and status = 'decided' and expires_at > now()
      returning id, window_name, partner_id, choice_n, body_hash, created_at, launch_id, ask_kind
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'window_name', t.window_name, 'partner_id', t.partner_id, 'choice_n', t.choice_n, 'body_hash', t.body_hash,
      'launch_id', t.launch_id, 'ask_kind', t.ask_kind) order by t.created_at), '[]'::jsonb)
    into v_ok from t;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status)), '[]'::jsonb)
    into v_closed from relay.perm_requests c
    where c.node = p_node and c.status = 'expired' and c.created_at > now() - interval '30 minutes';
  return jsonb_build_object('requests', v_ok, 'closed', v_closed);
end;
$function$;

create or replace function public.asn_relay_perm_req_decide(p_actor text, p_signed_user uuid, p_id uuid, p_choice_n integer, p_hash text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  r relay.perm_requests%rowtype;
  v_topic text;
begin
  if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_id is null or p_choice_n is null or p_choice_n not between 1 and 9 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform public.asn_relay_perm_req_expire();
  select * into r from relay.perm_requests where id = p_id for update;
  if not found or r.status <> 'pending' or r.expires_at <= now() then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not public.asn_user_owns_node(p_signed_user, r.node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if r.ask_kind is not null and not relay.node_cap_fresh(p_actor, 'ask_show') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_hash is distinct from r.body_hash then
    return jsonb_build_object('error', 'hash_mismatch');
  end if;
  if not exists (select 1 from jsonb_array_elements(r.options) o where (o->>'n')::int = p_choice_n)
     and not exists (select 1 from jsonb_array_elements(coalesce(r.options_full, '[]'::jsonb)) o where (o->>'n')::int = p_choice_n) then
    return jsonb_build_object('error', 'bad_choice');
  end if;
  update relay.perm_requests set status = 'decided', choice_n = p_choice_n, decided_by = p_signed_user, decided_at = now(),
    prompt_text = null, options = null, options_full = null, risk = null where id = r.id;
  select n.bell_topic into v_topic from relay.nodes n where n.id = r.node;
  return jsonb_build_object('ok', true, 'status', 'decided', 'bell_topic', v_topic);
end;
$function$;

create or replace function public.asn_relay_perm_req_result(p_node text, p_id uuid, p_status text, p_detail text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_n int;
begin
  if p_status is null or p_status not in ('done', 'failed', 'cancelled') or p_id is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.perm_requests
    set status = p_status, detail = left(regexp_replace(coalesce(p_detail, ''), '[[:cntrl:]]', ' ', 'g'), 200), prompt_text = null, options = null, options_full = null, risk = null
    where id = p_id and node = p_node and status in ('pending', 'decided', 'taken');
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text) from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_list(text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_take(text) from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_decide(text, uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_expire() from public, anon, authenticated;
revoke all on function public.asn_relay_perm_req_result(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text) to service_role;
grant execute on function public.asn_relay_perm_req_list(text, uuid) to service_role;
grant execute on function public.asn_relay_perm_req_take(text) to service_role;
grant execute on function public.asn_relay_perm_req_decide(text, uuid, uuid, integer, text) to service_role;
grant execute on function public.asn_relay_perm_req_expire() to service_role;
grant execute on function public.asn_relay_perm_req_result(text, uuid, text, text) to service_role;

drop function if exists relay.ask_show_ok(text, text);
drop function if exists relay.node_cap_at_least(text, text, integer);
drop function if exists relay.login_link_ok(text);
drop function if exists relay.login_code_hourly_limit();
drop function if exists relay.login_code_ttl();
drop function if exists relay.login_code_min_cap();

commit;
