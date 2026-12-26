begin;

insert into relay.notice_priority (topic, priority, adjustable) values ('mail_undone', 50, true)
on conflict (topic) do update set priority = excluded.priority, adjustable = excluded.adjustable;

create or replace function public.asn_relay_mail_undone_notice(p_node text, p_kind text, p_count integer, p_hours integer default null, p_partner_id text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_who text := '有夥伴';
  v_long text;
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
  if p_kind is null or p_kind not in ('gave_up', 'behind', 'no_reply') or p_count is null or p_count < 1 or p_count > 9999
     or (p_kind = 'gave_up') <> (p_hours is null) or p_hours < 1 or p_hours > 2160
     or p_partner_id !~ '^p_[0-9a-f]{20}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_partner_id is not null then
    v_who := left(btrim(regexp_replace(coalesce(relay.partner_name_on(p_node, p_partner_id), ''), '[[:cntrl:]]', '', 'g')), 40);
    if v_who = '' then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_who := '「' || v_who || '」';
  end if;
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    v_long := case when p_hours % 24 = 0 then (p_hours / 24) || ' 天' else p_hours || ' 小時' end;
    v_body := coalesce(nullif(v_computer, ''), '未命名設備') || '：' || v_who
      || case p_kind
           when 'gave_up' then '有 ' || p_count || ' 封信一直沒做完' || E'\n' || '已經交給它好幾次，每次都沒有做完，不會再自動重送。到它的對話看是哪幾封，還需要的話請它再做一次。'
           when 'behind' then '有 ' || p_count || ' 封信超過 ' || v_long || '沒處理' || E'\n' || '到它的對話看看是不是卡住了，再請它處理；不用做的，直接跟它說不用做。'
           else '有 ' || p_count || ' 封等回覆的信超過 ' || v_long || '沒回' || E'\n' || '信已經交給它了。到它的對話看看是不是卡住了，或請它先回。' end;
    v_res := public.asn_relay_send_notice(p_node, 'mail_undone', v_body, 6, interval '1 hour');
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
revoke all on function public.asn_relay_mail_undone_notice(text, text, integer, integer, text) from public, anon, authenticated;
grant execute on function public.asn_relay_mail_undone_notice(text, text, integer, integer, text) to service_role;

commit;
