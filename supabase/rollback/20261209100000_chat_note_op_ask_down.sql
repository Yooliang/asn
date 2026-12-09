-- 回復 20261209100000_chat_note_op_ask.sql：兩支函式換回上一版（20261208233000_chat_note.sql）。
-- 已經寫進對話的新代碼小字留著（內文就是完整句子，畫面照樣顯示）。回復後新版電腦端寄新代碼會收到 400、寫 log、畫面照舊用本機記錄。
begin;

create or replace function relay.chat_note_text(p_code text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case p_code
    when 'handover_ok' then ' 已換班，新視窗接手了。'
    when 'handover_noshow' then ' 換班未完成：舊視窗已關閉，新視窗沒有出現。'
    when 'handover_kept' then ' 沒有換班，舊視窗還在。'
  end;
$function$;
revoke all on function relay.chat_note_text(text) from public, anon, authenticated;

create or replace function public.asn_relay_chat_note(p_node text, p_partner_id text, p_code text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_name text;
  v_text text := relay.chat_note_text(p_code);
  v_res jsonb;
  v_id uuid;
begin
  if p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' or v_text is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_name := relay.partner_name_on(p_node, p_partner_id);
  if v_name is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtext('chat_note:' || p_node));
  if (select count(distinct coalesce(fanout_id, id)) from relay.messages
        where from_node = p_node and kind like 'sys:%' and created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_res := public.asn_relay_send(p_node, v_name, public.asn_person_alias(v_owner), null, v_name || v_text, null, false, null, false);
  v_id := nullif(v_res ->> 'id', '')::uuid;
  if v_id is null then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  update relay.messages set kind = 'sys:' || p_code, from_partner_id = p_partner_id,
      -- 沒有在線 ASN（fanout=0）時，回傳編號那一列是寄給本人代號、掛在電腦節點上的：沒有人會收它，寫入時就標已收。
      -- 同一次另外留給手機、網頁的列照舊未收。
      acked_at = case when id = v_id and v_res ->> 'fanout' = '0' then now() else acked_at end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb));
end;
$function$;
revoke all on function public.asn_relay_chat_note(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_chat_note(text, text, text) to service_role;

commit;
