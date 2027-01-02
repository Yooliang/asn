begin;

set local lock_timeout = '5s';

alter table relay.perm_requests add column if not exists taken_at timestamptz;
alter table relay.perm_requests add column if not exists reopened boolean not null default false;
alter table relay.perm_requests drop constraint if exists perm_requests_login_no_content_after_pending;
alter table relay.perm_requests add constraint perm_requests_login_no_content_after_pending check (
  (status = 'pending' or (login_url is null and req_pub is null))
  and (status in ('decided', 'taken') or reply_cipher is null)
);

create or replace function public.asn_relay_perm_req_take(p_node text, p_again boolean)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_ok jsonb;
  v_closed jsonb;
begin
  if p_again is not true then
    return public.asn_relay_perm_req_take(p_node);
  end if;
  perform public.asn_relay_perm_req_expire();
  update relay.perm_requests set status = 'taken', taken_at = now()
    where node = p_node and status = 'decided' and expires_at > now();
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'window_name', t.window_name, 'partner_id', t.partner_id, 'choice_n', t.choice_n, 'body_hash', t.body_hash,
      'launch_id', t.launch_id, 'ask_kind', t.ask_kind,
      'again', t.taken_at < now(), 'taken_sec', greatest(0, floor(extract(epoch from now() - t.taken_at)))::int)
      || case when t.reply_cipher is null then '{}'::jsonb else jsonb_build_object('cipher', t.reply_cipher) end order by t.created_at), '[]'::jsonb)
    into v_ok from relay.perm_requests t
    where t.node = p_node and t.status = 'taken' and t.taken_at is not null and t.expires_at > now();
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status)), '[]'::jsonb)
    into v_closed from relay.perm_requests c
    where c.node = p_node and c.status = 'expired' and c.created_at > now() - interval '30 minutes';
  return jsonb_build_object('requests', v_ok, 'closed', v_closed);
end;
$function$;
revoke all on function public.asn_relay_perm_req_take(text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_take(text, boolean) to service_role;

create or replace function public.asn_relay_perm_req_create(p_node text, p_window_name text, p_prompt_text text, p_complete boolean, p_options jsonb, p_hash text,
  p_options_full jsonb, p_risk jsonb, p_full_len integer, p_partner_id text default null, p_launch_id text default null, p_ask_kind text default null,
  p_login_url text default null, p_req_pub text default null)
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
  v_reopened boolean;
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
  if p_ask_kind is not null and p_ask_kind not in ('window', 'login', 'login_code') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_ask_kind is distinct from 'login_code' and (p_login_url is not null or p_req_pub is not null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_ask_kind = 'login_code' and (not relay.login_link_ok(p_login_url) or p_req_pub is null or p_req_pub !~ '^[A-Za-z0-9_-]{43}$') then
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
    if not exists (select 1 from relay.nodes n where n.owner_user = v_owner and n.status = 'active' and n.id <> p_node and relay.ask_show_ok(n.id, p_ask_kind)) then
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
  select coalesce((select q.status = 'expired' and q.body_hash = p_hash and q.expires_at > now() - interval '1 hour'
    from relay.perm_requests q where q.node = p_node and (q.window_name = v_name or q.partner_id = p_partner_id)
    order by q.created_at desc limit 1), false) into v_reopened;
  if not v_reopened and (select count(*) from relay.perm_requests where node = p_node and not reopened and created_at > now() - interval '1 hour') >= 60 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if p_ask_kind = 'login_code' and (select count(*) from relay.perm_requests where node = p_node and ask_kind = 'login_code' and created_at > now() - interval '1 hour') >= relay.login_code_hourly_limit() then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_pid := coalesce(p_partner_id, relay.partner_resolve(p_node, v_name, true));
  if relay.partner_name_on(p_node, v_pid) is null then
    v_pid := null;
  end if;
  insert into relay.perm_requests (tenant_id, node, window_name, prompt_text, complete, options, body_hash, options_full, risk, full_len, partner_id, launch_id, ask_kind, login_url, req_pub, reopened)
    values (v_t, p_node, v_name, p_prompt_text, coalesce(p_complete, false), v_opts, p_hash, v_full, v_risk, case when v_full is null then null else p_full_len end, v_pid, v_launch, p_ask_kind, p_login_url, p_req_pub, v_reopened)
    returning id, expires_at into v_id, v_exp;
  if p_ask_kind = 'login_code' then
    update relay.perm_requests set expires_at = now() + relay.login_code_ttl() where id = v_id returning expires_at into v_exp;
  end if;
  select coalesce(jsonb_agg(n.bell_topic), '[]'::jsonb) into v_topics
    from relay.nodes n where n.owner_user = v_owner and n.status = 'active' and n.id <> p_node and n.bell_topic is not null and coalesce(n.kind, '') <> 'web'
      and relay.ask_show_ok(n.id, p_ask_kind);
  return jsonb_build_object('id', v_id, 'expires_at', v_exp, 'bell_topics', v_topics, 'gated', p_ask_kind is not null);
end;
$function$;
revoke all on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text, text, text) to service_role;

commit;
