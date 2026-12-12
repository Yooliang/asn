begin;

create or replace function relay.node_cap_fresh(p_node text, p_cap text)
 returns boolean language sql stable set search_path to ''
as $function$
  select coalesce((
    select n.caps_at > now() - relay.online_window() * 4
       and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())
       and (n.caps ->> p_cap) ~ '^([1-9]|[1-9][0-9])$'
    from relay.nodes n
    where n.id = p_node and n.status = 'active'
  ), false);
$function$;
revoke all on function relay.node_cap_fresh(text, text) from public, anon, authenticated;

create or replace function public.asn_relay_set_node_caps(p_node text, p_caps jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_k text;
  v_n int;
begin
  if p_caps is null or jsonb_typeof(p_caps) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_k in select jsonb_object_keys(p_caps) loop
    if v_k <> 'login_phone'
       or jsonb_typeof(p_caps -> v_k) <> 'number'
       or (p_caps ->> v_k) !~ '^([1-9]|[1-9][0-9])$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  update relay.nodes set caps = p_caps, caps_at = now()
    where id = p_node and status = 'active'
      and (caps is distinct from p_caps or caps_at is null or caps_at <= now() - relay.online_window() * 3);
  get diagnostics v_n = row_count;
  if v_n = 0 and not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;

create or replace function public.asn_relay_launchers(p_actor text, p_ids uuid[], p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_mach jsonb; v_recent jsonb; v_t uuid;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'node', n.id, 'name', n.name, 'machine', n.machine, 'launcher', n.launcher, 'launcher_at', n.launcher_at,
      'platform', n.platform, 'launch_closed_reason', n.launch_closed_reason,
      'caps', case when n.caps_at > now() - relay.online_window() * 4
                    and exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()) then n.caps end,
      'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)
    into v_mach from relay.nodes n
    where n.status = 'active' and (n.launcher is not null or n.platform is not null or n.launch_closed_reason is not null)
      and n.tenant_id is not distinct from v_t;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'node', l.node, 'profile', l.profile, 'name', l.name, 'cwd', l.cwd,
      'status', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes' then 'failed' else l.status end,
      'detail', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes'
                     then '機器橋 2 分鐘內沒有取走（電腦可能沒開或橋沒在跑）' else l.detail end,
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used) order by l.created_at desc), '[]'::jsonb)
    into v_recent from (
      select * from relay.launches
      where tenant_id is not distinct from v_t
        and ((p_ids is null and created_at > now() - interval '7 days') or id = any(p_ids))
      order by created_at desc limit 30
    ) l;
  return jsonb_build_object('machines', v_mach, 'launches', v_recent);
end;
$function$;
revoke all on function public.asn_relay_launchers(text, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_launchers(text, uuid[], uuid) to service_role;

commit;
