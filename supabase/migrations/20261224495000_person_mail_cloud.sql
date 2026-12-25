begin;

CREATE OR REPLACE FUNCTION public.asn_relay_send_core(p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid, p_expects_reply boolean DEFAULT NULL::boolean, p_signed_user uuid DEFAULT NULL::uuid, p_as_person boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_topic text;
  v_id uuid;
  v_recent int;
  v_tenant uuid;
  v_to text := p_to_node;
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_from_node);
  v_owner uuid;
  v_alias text;
  v_person boolean := false;
  v_from_agent text := p_from_agent;
  v_person_user uuid := null;
  v_targets jsonb;
  v_phones jsonb;
  v_t jsonb;
  v_bells text[] := array[]::text[];
  v_head uuid;
  v_n int := 0;
begin
  if p_body is null or char_length(p_body) < 1 or char_length(p_body) > 20000 then
    return jsonb_build_object('error', 'bad_body');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_from_node;
  select owner_user into v_owner from relay.tenants where id = v_tenant;
  v_alias := public.asn_person_alias(v_owner);
  if p_to_node = 'XISU' and not exists (select 1 from relay.nodes where id = 'XISU')
     and (p_to_agent is null or p_to_agent = '' or p_to_agent ~ '^u:[0-9a-f]{12}$') then
    if v_alias is null then
      return jsonb_build_object('error', 'unknown_to_node');
    end if;
    p_to_node := v_alias;
  end if;

  if p_to_node ~ '^u:[0-9a-f]{12}$' then
    if v_alias is null or p_to_node <> v_alias then
      return jsonb_build_object('error', 'unknown_to_node');
    end if;
    p_to_agent := v_alias;
    select coalesce(
        (select t.character_node from relay.tenants t where t.id = v_tenant),
        (select o.id from relay.nodes o where o.tenant_id = v_tenant and o.role = 'owner' and o.status = 'active' limit 1),
        (select n.id from relay.nodes n where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner and coalesce(n.kind, '') <> 'web' order by n.created_at limit 1))
      into v_to;
  end if;

  if v_alias is not null and v_owner is not null
     and (p_to_agent is null or p_to_agent = '' or p_to_agent = v_alias)
     and v_to is distinct from p_from_node
     and exists (
       select 1 from relay.nodes rn
       where rn.id = v_to and rn.tenant_id = v_tenant and rn.status = 'active'
         and (rn.role = 'owner' or rn.id = (select t.character_node from relay.tenants t where t.id = v_tenant)))
     and not exists (
       select 1 from relay.asn_presence ap
       where ap.node = v_to and ap.updated_at > now() - relay.online_window()) then
    p_to_agent := v_alias;
  end if;

  if coalesce(p_as_person, false) and v_signed and v_owner is not null and p_signed_user = v_owner
     and p_to_agent is distinct from v_alias
     and not exists (select 1 from relay.asn_presence ap where ap.node = v_to and ap.window_name = p_to_agent
       and coalesce(ap.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse')) then
    v_person := true;
    v_from_agent := v_alias;
    v_person_user := v_owner;
  end if;

  select count(distinct coalesce(fanout_id, id)) into v_recent from relay.messages
    where from_node = p_from_node and created_at > now() - interval '1 minute';

  if p_reply_to is not null and not exists (
    select 1 from relay.messages where id = p_reply_to and tenant_id is not distinct from v_tenant
  ) then
    p_reply_to := null;
  end if;

  if not v_person and v_owner is not null and p_to_agent = v_alias then
    if v_recent >= 30 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'agent', t.window_name, 'bell', t.bell_topic)
             order by t.is_first desc, t.updated_at desc, t.node, t.window_name), '[]'::jsonb)
      into v_targets
      from (
        select p.node, p.window_name, n.bell_topic, p.updated_at, (p.node = v_to) as is_first
        from relay.asn_presence p join relay.nodes n on n.id = p.node
        where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner
          and coalesce(n.kind, '') <> 'web'
          and n.created_via is distinct from 'cloud-invite'
          and coalesce(p.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')
          and p.updated_at > now() - relay.online_window()
        order by (p.node = v_to) desc, p.updated_at desc, p.node, p.window_name
        limit 10
      ) t;
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'agent', t.window_name, 'bell', t.bell_topic) order by t.node), '[]'::jsonb)
      into v_phones
      from (
        select distinct on (p.node) p.node, p.window_name, n.bell_topic
        from relay.asn_presence p join relay.nodes n on n.id = p.node
        where n.tenant_id = v_tenant and n.status = 'active' and n.owner_user = v_owner
          and n.platform in ('android', 'ios')
          and p.updated_at > now() - interval '30 days'
          and not exists (select 1 from relay.asn_presence q where q.node = p.node and q.updated_at > now() - relay.online_window())
          and (select count(*) from (select 1 from relay.messages m where m.to_node = p.node and m.acked_at is null and m.to_agent is distinct from v_alias limit 100) c) < 100
        order by p.node, p.updated_at desc
        limit 5
      ) t;
    if jsonb_array_length(v_targets) = 0 then
      select n.bell_topic, n.id into v_topic, v_to
        from relay.nodes n
        where n.tenant_id = v_tenant and n.status = 'active' and coalesce(n.kind, '') <> 'web'
          and n.created_via is distinct from 'cloud-invite'
          and (n.id = v_to or n.owner_user = v_owner)
        order by
          case
            when exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and np.updated_at > now() - relay.online_window())
              and not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and gp.updated_at > now() - relay.online_window()) then 1
            when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and not exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and np.updated_at > now() - relay.online_window()) then 2
            when not exists (select 1 from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless'))
              and exists (select 1 from relay.asn_presence np where np.node = n.id and np.kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') and np.updated_at > now() - relay.online_window()) then 3
            else 0
          end,
          (n.id = v_to) desc,
          (select max(gp.updated_at) from relay.asn_presence gp where gp.node = n.id and coalesce(gp.kind, '') not in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless')) desc nulls last,
          n.created_at
        limit 1;
      if v_topic is null then
        return jsonb_build_object('error', 'unknown_to_node');
      end if;
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user)
        values (p_from_node, v_from_agent, v_to, p_to_agent, p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner)
        returning id into v_id;
      v_bells := array[v_topic];
      for v_t in select value from jsonb_array_elements(v_phones) loop
        update relay.messages set fanout_id = v_id where id = v_id and fanout_id is null;
        insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
          values (p_from_node, v_from_agent, v_t->>'node', v_t->>'agent', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_id);
        if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
      end loop;
      for v_t in select value from jsonb_array_elements(relay.web_lane_targets(v_tenant, v_owner, p_from_node)) loop
        update relay.messages set fanout_id = v_id where id = v_id and fanout_id is null;
        insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
          values (p_from_node, v_from_agent, v_t->>'node', 'web', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_id);
        if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
      end loop;
      return jsonb_build_object('id', v_id, 'bell_topic', v_topic, 'bell_topics', to_jsonb(v_bells), 'fanout', 0);
    end if;
    v_targets := v_targets || v_phones;
    for v_t in select value from jsonb_array_elements(v_targets) loop
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
        values (p_from_node, v_from_agent, v_t->>'node', v_t->>'agent', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_head)
        returning id into v_id;
      if v_head is null then
        v_head := v_id;
        update relay.messages set fanout_id = v_head where id = v_head;
      end if;
      v_n := v_n + 1;
      if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
    end loop;
    for v_t in select value from jsonb_array_elements(relay.web_lane_targets(v_tenant, v_owner, p_from_node)) loop
      insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user, fanout_id)
        values (p_from_node, v_from_agent, v_t->>'node', 'web', p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_owner, v_head);
      if not (v_t->>'bell' = any(v_bells)) then v_bells := v_bells || (v_t->>'bell'); end if;
    end loop;
    return jsonb_build_object('id', v_head, 'bell_topic', v_bells[1], 'bell_topics', to_jsonb(v_bells), 'fanout', v_n);
  end if;

  select bell_topic into v_topic from relay.nodes
    where id = v_to and status = 'active' and tenant_id is not distinct from v_tenant;
  if v_topic is null then
    return jsonb_build_object('error', 'unknown_to_node');
  end if;
  if v_recent >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.messages (from_node, from_agent, to_node, to_agent, body, reply_to, tenant_id, expects_reply, owner_signed, person_user)
    values (p_from_node, v_from_agent, v_to, p_to_agent, p_body, p_reply_to, v_tenant, p_expects_reply, v_signed, v_person_user)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;

commit;
