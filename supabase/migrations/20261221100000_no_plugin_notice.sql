begin;

insert into relay.notice_priority (topic, priority, adjustable) values ('no_plugin', 50, false)
on conflict (topic) do update set priority = excluded.priority, adjustable = excluded.adjustable;

create or replace function public.asn_relay_no_plugin_notice(p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_body := coalesce(nullif(v_computer, ''), '未命名設備') || '：有夥伴視窗沒有載入 ASN 外掛' || E'\n'
      || '沒有外掛，夥伴的回信要靠命令列寄出，ASN 已經這樣提示它們，信照樣送得到。想讓回信走原本的路，請到這台電腦的 ASN 設定安裝外掛，再重開那些夥伴視窗。';
    v_res := public.asn_relay_send_notice(p_node, 'no_plugin', v_body, 1, interval '7 days');
    if v_res is null or v_res ? 'error' then
      v_notify := 'failed';
    else
      v_notify := coalesce(v_res ->> 'notify', 'failed');
      v_topics := coalesce(v_res -> 'bell_topics', '[]'::jsonb);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'notify', v_notify, 'bell_topics', v_topics);
end;
$function$;
revoke all on function public.asn_relay_no_plugin_notice(text) from public, anon, authenticated;
grant execute on function public.asn_relay_no_plugin_notice(text) to service_role;

commit;
