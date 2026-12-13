begin;

alter table relay.launches add column if not exists stuck_code text;
alter table relay.launches drop constraint if exists launches_stuck_code_check;
alter table relay.launches add constraint launches_stuck_code_check check (stuck_code is null or stuck_code ~ '^[a-z][a-z0-9_]{0,31}$');

drop function if exists public.asn_relay_launch_result(text, uuid, text, text, text);

create or replace function public.asn_relay_launch_result(p_node text, p_id uuid, p_status text, p_detail text, p_model_used text, p_stuck_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if p_status not in ('ok', 'failed', 'unconfirmed') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.launches
    set status = p_status, detail = left(p_detail, 500), done_at = now(),
        model_used = case when relay.valid_model_id(p_model_used) then p_model_used else model_used end,
        stuck_code = case when p_stuck_code ~ '^[a-z][a-z0-9_]{0,31}$' then p_stuck_code end
    where id = p_id and node = p_node and status in ('taken', 'unconfirmed');
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_launch_result(text, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_launch_result(text, uuid, text, text, text, text) to service_role;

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
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used, 'stuck_code', case when l.status = 'unconfirmed' then l.stuck_code end) order by l.created_at desc), '[]'::jsonb)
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
