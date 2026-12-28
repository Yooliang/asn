begin;

set local lock_timeout = '5s';

create or replace function public.asn_device_code_approve(p_user uuid, p_user_hash text, p_node_id text, p_name text, p_bell_topic text,
  p_vendor text default null, p_account text default null, p_bind boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_code relay.device_codes%rowtype;
  v_name text := nullif(btrim(p_name), '');
  v_id text := nullif(btrim(p_node_id), '');
  v_tries int := 0;
  v_cloud boolean;
  v_kind text;
  v_machine text;
  v_via text;
  v_res jsonb;
  v_node_name text;
begin
  if p_user is null or p_user_hash is null or p_bell_topic is null
     or (v_name is not null and (char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]'))
     or (v_id is not null and v_id !~ '^[A-Za-z0-9_-]{1,32}$')
     or ((p_vendor is null) <> (p_account is null))
     or (p_vendor is not null and (p_vendor not in ('claude', 'codex', 'grok', 'muse') or char_length(p_account) not between 3 and 120
         or p_account <> lower(p_account) or p_account !~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if (select count(*) from relay.device_code_attempts where user_id = p_user and at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  select * into v_code from relay.device_codes
    where user_hash = p_user_hash and status = 'pending' and expires_at > now() for update;
  if not found then
    select jsonb_build_object('id', n.id, 'name', coalesce(nullif(left(btrim(regexp_replace(coalesce(n.name, ''), '[[:cntrl:]]', '', 'g')), 40), ''), relay.device_label(n.id)),
             'kind', case when c.for_node is not null then 'bind' when c.client_kind = 'cloud' then 'cloud' else 'host' end)
           || case when c.for_node is not null then jsonb_build_object('signed', true, 'bell_topics', '[]'::jsonb)
                   else jsonb_build_object('bind_vendor', c.bind_vendor, 'bind_account', c.bind_account) end
      into v_res
      from relay.device_codes c join relay.nodes n on n.id = c.node_id and n.owner_user = p_user and n.status = 'active'
     where c.user_hash = p_user_hash and c.status in ('approved', 'consumed') and c.approved_user = p_user and c.expires_at > now()
       and (c.for_node is null or (coalesce(p_bind, false) and exists (
             select 1 from relay.device_keys k where k.node = c.for_node and k.sign_pub = c.for_pub and k.signed_by = p_user)));
    if v_res is not null then
      v_t := relay.asn_ensure_tenant(p_user, null);
      return case when v_t.status = 'active' then v_res else jsonb_build_object('error', 'tenant_inactive') end;
    end if;
    insert into relay.device_code_attempts (user_id) values (p_user);
    return jsonb_build_object('error', 'invalid_code');
  end if;
  if v_code.for_node is not null then
    if not coalesce(p_bind, false) then
      return jsonb_build_object('error', 'invalid_code');
    end if;
    if not public.asn_user_owns_node(p_user, v_code.for_node) or not relay.asn_device_key_bind_target_ok(v_code.for_node) then
      insert into relay.device_code_attempts (user_id) values (p_user);
      return jsonb_build_object('error', 'invalid_code');
    end if;
    v_t := relay.asn_ensure_tenant(p_user, null);
    if v_t.status <> 'active' then
      return jsonb_build_object('error', 'tenant_inactive');
    end if;
    v_res := public.asn_relay_device_key_publish_signed(v_code.for_node, v_code.for_pub, 'desktop', p_user);
    if v_res is null or v_res ? 'error' or coalesce((v_res ->> 'signed')::boolean, false) is not true then
      return jsonb_build_object('error', 'invalid_code');
    end if;
    update relay.device_codes set status = 'consumed', approved_user = p_user, node_id = v_code.for_node where id = v_code.id;
    select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_node_name from relay.nodes where id = v_code.for_node;
    insert into relay.account_events (user_id, event, node) values (p_user, 'device_key_bound', v_code.for_node);
    return jsonb_build_object('id', v_code.for_node, 'name', coalesce(nullif(v_node_name, ''), relay.device_label(v_code.for_node)),
      'kind', 'bind', 'signed', true, 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb));
  end if;
  v_cloud := coalesce(v_code.client_kind = 'cloud', false);
  if p_vendor is not null and not v_cloud then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_vendor is not null and v_code.claim_vendor is not null
     and (p_vendor <> v_code.claim_vendor or p_account <> v_code.claim_account) then
    return jsonb_build_object('error', 'account_mismatch');
  end if;
  v_name := coalesce(v_name, v_code.client_name);
  if v_name is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= relay.node_cap_total(p_user)
     or (v_cloud and (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') >= relay.node_cap_cloud(p_user)) then
    return jsonb_build_object('error', 'too_many');
  end if;
  v_kind := case when v_cloud then 'cloud' else 'other' end;
  v_machine := case when v_cloud then '雲端代理' else v_name end;
  v_via := case when v_cloud then 'cloud-invite' else 'device-code' end;
  if v_id is not null then
    if (v_t.id_prefix is not null and left(v_id, char_length(v_t.id_prefix)) <> v_t.id_prefix)
       or (v_t.id_prefix is null and v_id ~ '^t[0-9]+-') then
      return jsonb_build_object('error', 'bad_id_prefix', 'prefix', v_t.id_prefix);
    end if;
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, v_kind, 'member', false, v_machine, 'active', null, v_t.id, p_user, v_via);
    exception when unique_violation then
      return jsonb_build_object('error', 'id_taken');
    end;
  else
    loop
      v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
      begin
        insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
          values (v_id, v_name, 'pending:' || gen_random_uuid()::text, p_bell_topic, v_kind, 'member', false, v_machine, 'active', null, v_t.id, p_user, v_via);
        exit;
      exception when unique_violation then
        v_tries := v_tries + 1;
        if v_tries >= 5 then
          return jsonb_build_object('error', 'internal');
        end if;
      end;
    end loop;
  end if;
  if v_code.for_pub is not null and not v_cloud then
    perform public.asn_relay_device_key_publish_signed(v_id, v_code.for_pub, 'desktop', p_user);
  end if;
  update relay.device_codes set status = 'approved', approved_user = p_user, node_id = v_id, bell_topic = p_bell_topic,
    bind_vendor = p_vendor, bind_account = p_account where id = v_code.id;
  insert into relay.account_events (user_id, event, node)
    values (p_user, case when v_cloud then 'cloud_node_claimed' else 'device_code_approved' end, v_id);
  return jsonb_build_object('id', v_id, 'name', v_name, 'kind', case when v_cloud then 'cloud' else 'host' end,
    'bind_vendor', p_vendor, 'bind_account', p_account);
end;
$function$;
revoke all on function public.asn_device_code_approve(uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_device_code_approve(uuid, text, text, text, text, text, text, boolean) to service_role;

commit;
