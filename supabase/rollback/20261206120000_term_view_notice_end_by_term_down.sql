-- 回復 20261206120000_term_view_notice_end_by_term.sql：asn_relay_term_view_notice 換回套用前的原文（信裡寫「請到「電腦」按結束，並到設定頁「認得的電腦」檢查」）。
-- 資料不動：沒有改表、沒有刪任何列。換回之後，信裡的「按結束」指的是已經拿掉的頂端紅條按鈕，電腦端不再有那顆鈕：只在要退回舊版電腦端（還有紅條）時才跑本檔。
begin;

-- asn_relay_term_view_notice(text, uuid)（原定義：20261124100000_unnamed_device_label.sql）
create or replace function public.asn_relay_term_view_notice(p_node text, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  r relay.term_views%rowtype;
  v_owner uuid;
  v_computer text;
  v_viewer text;
  v_window text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
begin
  select * into r from relay.term_views where id = p_id and to_node = p_node and status in ('accepted', 'watching', 'paused') for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if r.notified_at is not null then
    return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', '[]'::jsonb);
  end if;
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found or v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  select left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_viewer from relay.nodes where id = r.from_node;
  perform pg_advisory_xact_lock(hashtext('term_view_notice:' || p_node));
  v_window := left(regexp_replace(r.window_name, '[[:cntrl:]]', '', 'g'), 64);
  if r.scope = 'input' then
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_viewer, ''), relay.device_label(r.from_node)) || '」正在操作夥伴「' || v_window || '」的終端' || E'\n'
      || '可以在「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」打任何字，包括回答權限框。如果不是你，請馬上到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」按結束，並到設定頁「認得的電腦」檢查。';
  else
    v_body := coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '：「' || coalesce(nullif(v_viewer, ''), relay.device_label(r.from_node)) || '」正在看夥伴「' || v_window || '」的畫面' || E'\n'
      || '如果不是你，請到「' || coalesce(nullif(v_computer, ''), relay.device_label(p_node)) || '」按結束，並到設定頁「認得的電腦」檢查。';
  end if;
  -- 限流（同一節點每小時 30 封）由 asn_relay_send_notice 依「節點＋種類」計算
  v_res := public.asn_relay_send_notice(p_node, 'view', v_body, 30, interval '1 hour');
  if v_res is null or v_res ? 'error' or v_res ->> 'notify' = 'failed' then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  if v_res ->> 'notify' <> 'sent' then
    return jsonb_build_object('ok', true, 'notify', v_res ->> 'notify', 'bell_topics', '[]'::jsonb);
  end if;
  update relay.term_views set notified_at = now() where id = r.id;
  v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_term_view_notice(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_term_view_notice(text, uuid) to service_role;

commit;
