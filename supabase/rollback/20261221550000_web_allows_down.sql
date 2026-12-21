begin;

create or replace function public.asn_relay_push_targets(p_user uuid, p_kind text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
begin
  if p_kind is null or p_kind not in ('owner_mail', 'waiting', 'confirm') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null then
    return jsonb_build_object('targets', '[]'::jsonb);
  end if;
  -- 需要你確認（confirm）：有人在等，不受每台 60 秒一則的名額限制、也不佔名額（不更新 last_sent_at）。
  -- 同一個請求在 Edge 已去重，另有每台 10 秒一則的防洪；前景不推的規則照舊
  if p_kind = 'confirm' then
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'token', t.token) order by t.node), '[]'::jsonb) into v_out
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes');
    return jsonb_build_object('targets', v_out);
  end if;
  with due as (
    select t.node
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes')
  ), sent as (
    update relay.push_tokens t set last_sent_at = now()
      from due
     where t.node = due.node and (t.last_sent_at is null or t.last_sent_at < now() - interval '60 seconds')
    returning t.node, t.token
  )
  select coalesce(jsonb_agg(jsonb_build_object('node', node, 'token', token) order by node), '[]'::jsonb) into v_out from sent;
  return jsonb_build_object('targets', v_out);
end;
$function$;

revoke all on function public.asn_relay_push_targets(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_push_targets(uuid, text) to service_role;

drop function if exists public.asn_relay_web_allow_consume(uuid, uuid, text, jsonb);
drop function if exists public.asn_relay_web_allow_decide(uuid, text, uuid, text, text, text);
drop function if exists public.asn_relay_web_allow_sign_fields(uuid, text, uuid);
drop function if exists public.asn_relay_web_allow_list(uuid, text);
drop function if exists public.asn_relay_web_allow_cancel(uuid, uuid, uuid);
drop function if exists public.asn_relay_web_allow_status(uuid, uuid, uuid);
drop function if exists public.asn_relay_web_allow_create(uuid, uuid, text, jsonb);
drop function if exists relay.web_allow_sweep(uuid);
drop function if exists relay.web_allow_log(uuid, text);
drop function if exists relay.web_allow_target_hash(jsonb);
drop function if exists relay.web_allow_target_ok(text, jsonb);
drop function if exists relay.web_allow_phones(uuid);
drop function if exists relay.web_allow_level(text);
drop function if exists relay.web_allow_limits();
drop table if exists relay.web_allow_events;
drop table if exists relay.web_allows;

commit;
