begin;

alter table relay.launches add column if not exists cancel_status text;
alter table relay.launches add column if not exists cancel_by text;
alter table relay.launches add column if not exists cancel_at timestamptz;
alter table relay.launches add column if not exists cancel_taken_at timestamptz;
alter table relay.launches add column if not exists cancel_outcome text;
alter table relay.launches add column if not exists cancel_detail text;
alter table relay.launches drop constraint if exists launches_cancel_status_check;
alter table relay.launches add constraint launches_cancel_status_check check (cancel_status is null or cancel_status in ('pending', 'taken', 'done'));
alter table relay.launches drop constraint if exists launches_cancel_outcome_check;
alter table relay.launches add constraint launches_cancel_outcome_check check (cancel_outcome is null or cancel_outcome in ('closed', 'gone', 'refused'));
create index if not exists launches_cancel_by_idx on relay.launches (cancel_by, cancel_at) where cancel_by is not null;

create or replace function public.asn_relay_launch_cancel(p_actor text, p_id uuid, p_signed_user uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_t uuid; v_l relay.launches%rowtype; v_topic text;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select * into v_l from relay.launches
    where id = p_id and tenant_id is not distinct from v_t and created_at > now() - interval '1 day' for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_l.cancel_status is not null then
    return jsonb_build_object('ok', true, 'cancel_status', v_l.cancel_status, 'cancel_outcome', v_l.cancel_outcome, 'cancel_detail', v_l.cancel_detail);
  end if;
  if (select count(*) from relay.launches where cancel_by = p_actor and cancel_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if v_l.status = 'pending' then
    update relay.launches set status = 'failed', detail = '已取消（電腦還沒取走這個要求）', done_at = now(),
        cancel_status = 'done', cancel_by = p_actor, cancel_at = now(), cancel_outcome = 'gone', cancel_detail = '已經不在了'
      where id = p_id;
    return jsonb_build_object('ok', true, 'cancel_status', 'done', 'cancel_outcome', 'gone', 'cancel_detail', '已經不在了');
  end if;
  update relay.launches set cancel_status = 'pending', cancel_by = p_actor, cancel_at = now() where id = p_id;
  select bell_topic into v_topic from relay.nodes where id = v_l.node;
  return jsonb_build_object('ok', true, 'cancel_status', 'pending', 'bell_topic', v_topic);
end;
$function$;
revoke all on function public.asn_relay_launch_cancel(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_launch_cancel(text, uuid, uuid) to service_role;

create or replace function public.asn_relay_launch_cancels_pending(p_node text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_out jsonb;
begin
  update relay.launches set cancel_status = 'done', cancel_outcome = 'refused', cancel_detail = '那台電腦沒有回應取消要求，請到那台電腦確認那扇視窗'
    where node = p_node and cancel_status = 'taken' and cancel_taken_at <= now() - interval '2 minutes';
  with t as (
    update relay.launches set cancel_status = 'taken', cancel_taken_at = now()
      where node = p_node and cancel_status = 'pending'
      returning id, cancel_by, cancel_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'requested_by', t.cancel_by) order by t.cancel_at), '[]'::jsonb)
    into v_out from t;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_launch_cancels_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_launch_cancels_pending(text) to service_role;

create or replace function public.asn_relay_launch_cancel_result(p_node text, p_id uuid, p_outcome text, p_detail text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if p_outcome is null or p_outcome not in ('closed', 'gone', 'refused') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.launches
    set cancel_status = 'done', cancel_outcome = p_outcome, cancel_detail = left(p_detail, 500),
        status = case when p_outcome <> 'refused' and status in ('pending', 'taken', 'unconfirmed') then 'failed' else status end,
        detail = case when p_outcome <> 'refused' and status in ('pending', 'taken', 'unconfirmed') then left(p_detail, 500) else detail end,
        done_at = case when p_outcome <> 'refused' and status in ('pending', 'taken', 'unconfirmed') then now() else done_at end
    where id = p_id and node = p_node and cancel_status = 'taken';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_launch_cancel_result(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_launch_cancel_result(text, uuid, text, text) to service_role;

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
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used, 'stuck_code', case when l.status = 'unconfirmed' then l.stuck_code end,
      'cancel_status', l.cancel_status, 'cancel_outcome', l.cancel_outcome, 'cancel_detail', l.cancel_detail) order by l.created_at desc), '[]'::jsonb)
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
