-- 退回 20261129300000_inbox_hold_kind.sql：刪掉五參數版，換回四參數版（本體逐字等於 20261124100000_unnamed_device_label.sql 的定義）。不動任何資料；已寄出的通知信留著。
-- 退回後 Edge 若還在送 p_kind（只有 auth 時才送），呼叫會失敗只記 log、不影響名單；要退回請先退 Edge 再退這支。
begin;

drop function if exists public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean, text);

create or replace function public.asn_relay_set_inbox_hold(p_node text, p_until timestamptz, p_held integer default 0, p_capped boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_old timestamptz;
  v_new timestamptz;
  v_owner uuid;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select inbox_hold_until, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_old, v_computer
    from relay.nodes where id = p_node and status = 'active' for update;
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_new := case when p_until is null then null else least(greatest(p_until, now()), now() + interval '8 days') end;
  update relay.nodes set inbox_hold_until = v_new where id = p_node;
  if v_new is not null and v_new > now() then
    if v_old is null or v_old <= now() - interval '15 minutes' then
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：Claude 額度用完' || E'\n' || '收發室約 ' || to_char(v_new at time zone 'Asia/Taipei', 'HH24:MI')
        || '（台北）重置；扣住 ' || least(greatest(coalesce(p_held, 0), 0), 99999) || ' 封，重置後自動轉交。';
    elsif coalesce(p_capped, false) then
      v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：扣住的信已達上限' || E'\n' || '超過的先不收（留在伺服器，重置後再處理）。';
    end if;
    if v_body is not null then
      select owner_user into v_owner from relay.nodes where id = p_node;
      if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
        perform pg_advisory_xact_lock(hashtext('inbox_hold:' || p_node));
          v_res := public.asn_relay_send_notice(p_node, 'quota', v_body, 3, interval '1 hour');
          if v_res is null or v_res ? 'error' then
            v_notify := 'failed';
          else
            v_notify := coalesce(v_res ->> 'notify', 'failed');
            v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
          end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_set_inbox_hold(text, timestamptz, integer, boolean) to service_role;

commit;
