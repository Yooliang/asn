-- #3066 在一對一對話記一行系統小字（兩邊裝置都看得到）。第一個使用者是換班的結果：電腦端做完換班（不論誰按的）回報一次。
--  1. relay.messages.kind 多收 sys:<代碼>（原本只收 notice:*）。新版畫面依 kind 自己寫字；信的內文放同一句，給舊版畫面看。
--  2. relay.chat_note_text(代碼)：代碼與句子的清單，後台只有這一處；要加新的小字就重定義它（畫面那一處是 app/ui/lib/chat/chat-note.mjs）。
--  3. 新函式 asn_relay_chat_note(節點, 夥伴編號, 代碼)：寄件名與夥伴編號由後台依編號填，只能替自己節點的夥伴寄；
--     收件人固定是本人代號（本人的各裝置與網頁）。同一節點一小時最多 20 次。
--  4. asn_relay_inbox（收發室整台電腦拉信、轉進視窗用的那一支）不回 sys:* 的信：任何版本的收發橋都拿不到，
--     不會轉給 AI 視窗，也不會因為認不得收件名而回彈信給夥伴。ASN 畫面用自己的視窗名收信（asn_relay_inbox_agent），不受影響。
--     沒有任何 ASN 在線時留的那一列（收件名是本人代號）寫入時就標記已收，本人之後從往來記錄看到。
--     asn_relay_inbox 的其餘條件、欄位、權限和上一版（20261130300000_inbox_partner_id.sql）相同。
-- 只放寬檢查條件與加函式，不改、不刪任何資料列。
-- 部署順序：先本 migration、再 relay 函式、最後發 App。
-- 回復：supabase/rollback/20261208233000_chat_note_down.sql
begin;

alter table relay.messages drop constraint if exists messages_kind_check;
alter table relay.messages add constraint messages_kind_check
  check (kind is null or kind ~ '^(notice|sys):[a-z_]{1,30}$') not valid;
alter table relay.messages validate constraint messages_kind_check;

-- asn_relay_inbox（原定義：20261130300000_inbox_partner_id.sql）
create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (m.kind is null or m.kind not like 'sys:%')
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.machine = '雲端代理' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_inbox(text, text[]) from public, anon, authenticated;
grant execute on function public.asn_relay_inbox(text, text[]) to service_role;

-- 代碼清單（後台唯一一處）：夥伴名字後面接的那一句；不認得的代碼回空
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

-- asn_relay_compact_notice（原定義：20261208160000_compact_notice_advanced_location.sql）
-- 多一種 auto_noshow（#3065）：自動交接關了舊視窗、沒確認到新視窗，不能寄「已自動交接」。其餘一字不改。
create or replace function public.asn_relay_compact_notice(p_node text, p_window text, p_count integer, p_kind text, p_reason text, p_pct integer, p_partner_id text default null, p_n integer default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_computer text;
  v_win text;
  v_dev text;
  v_body text;
  v_res jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_notify text := 'skipped';
  v_how text;
  v_name text := p_window; -- 夥伴名；帶了夥伴編號就換成那位夥伴目前的名字，呼叫端給的名字不看
  v_n text := case when p_n is null then 'N' else least(10, greatest(2, p_n))::text end; -- 設定的次數（2～10）；沒帶就不寫數字
begin
  select owner_user, left(btrim(regexp_replace(coalesce(name, ''), '[[:cntrl:]]', '', 'g')), 40) into v_owner, v_computer
    from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_partner_id is not null then
    if p_partner_id !~ '^p_[0-9a-f]{20}$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    v_name := relay.partner_name_on(p_node, p_partner_id);
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  v_win := left(btrim(regexp_replace(coalesce(v_name, ''), '[[:cntrl:]]', '', 'g')), 40);
  if v_win = ''
     or p_count is null or p_count < 1 or p_count > 100
     or p_kind is null or p_kind not in ('auto', 'auto_noshow', 'remind_quota', 'remind_unknown', 'remind_off', 'remind_failed', 'remind_failed_retry')
     or (p_pct is not null and (p_pct < 0 or p_pct > 100))
     or (p_kind = 'remind_quota' and (p_reason is null or p_reason not in ('5 小時', '每週')))
     or (p_kind <> 'remind_quota' and p_reason is not null) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_dev := coalesce(nullif(v_computer, ''), relay.device_label(p_node));
  if v_owner is not null and public.asn_user_owns_node(v_owner, p_node) then
    perform pg_advisory_xact_lock(hashtext('compact_notice:' || p_node));
    v_how := '到 設定 → 設備 → ' || v_dev || ' → 工作管理員，按「交接」。';
    v_body := v_dev || '：' || v_win || ' 壓縮 ' || p_count || ' 次，'
      || case p_kind when 'auto' then '已自動交接' when 'auto_noshow' then '自動交接未完成' when 'remind_failed_retry' then '自動交接沒成功' else '請交接' end || E'\n'
      || case p_kind
           when 'auto'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度還夠，已經交給新視窗接手。' || E'\n'
                  || '做了這些：查額度' || case when p_pct is not null then '（5 小時剩 ' || p_pct || '%）' else '' end || '、寫交接檔、開新視窗、關掉舊視窗。' || E'\n'
                  || '新視窗的名字還是「' || v_win || '」，壓縮次數從 0 次算起。' || E'\n'
                  || '不想自動交接：設定 → 進階設定 → Claude，取消勾選「壓縮 ' || v_n || ' 次自動交接」。'
           when 'auto_noshow'
             then '「' || v_win || '」自動交接時舊視窗已經關閉，但沒有確認到新視窗出現。' || E'\n'
                  || '請到 ' || v_dev || ' 看一下新視窗有沒有開起來；交接檔已經寫好。'
           when 'remind_quota'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，額度不夠（' || p_reason || case when p_pct is not null then '剩 ' || p_pct || '%' else '' end || '），沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || '額度恢復後，' || v_how
           when 'remind_unknown'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，讀不到額度，沒有自動交接。' || E'\n'
                  || '做了這些：只寄這封信，沒有動那個視窗。' || E'\n'
                  || v_how
           when 'remind_off'
             then '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次。你在設定裡取消了自動交接，所以只提醒。' || E'\n'
                  || v_how
           when 'remind_failed_retry'
             then '這次自動交接沒成功。之後用量再快滿時，我會再叫它交接一次。' || E'\n'
                  || '想現在就交接：' || v_how
           else
                  '「' || v_win || '」這次開窗後已壓縮 ' || p_count || ' 次，這次自動交接沒成功，所以只提醒。' || E'\n'
                  || v_how
         end;
    v_res := public.asn_relay_send_notice(p_node, 'compact', v_body, 6, interval '1 hour');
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
revoke all on function public.asn_relay_compact_notice(text, text, integer, text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_compact_notice(text, text, integer, text, text, integer, text, integer) to service_role;

commit;
