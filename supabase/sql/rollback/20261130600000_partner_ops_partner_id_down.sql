-- 回復 20261130600000_partner_ops_partner_id.sql（#2479 B3）：
--   asn_relay_partner_op 換回 20261129800000 的 8 個參數版；asn_relay_partner_ops、asn_relay_partner_op_pending 換回 20261022120000 的原文
--   （函式名是改名後的 asn_）；asn_relay_partner_archive 換回 20261123120000 的原文。
-- relay.partner_ops.partner_id 欄留著不拿掉：舊版函式不讀不寫它，已經記下的值原樣保留；本張可以再套一次。
-- 順序：
--   1. relay 函式已經換成本張版本的話，先把 relay 函式換回上一版（上一版只送 8 個參數；不換回的話，帶夥伴編號的管理視窗要求會回錯）。
--   2. 要退到更早的版本時，本檔最先跑，再跑 20261130500000、20261129800000、20261125410000、20261123120000 的回復檔。
--      沒先跑本檔就跑那三支改管理視窗函式的回復檔，會變成同名兩支、8 個參數的呼叫分不出要叫哪一支；
--      沒先跑本檔就跑 20261130500000 的回復檔，本張的函式會找不到三個參數的 relay.partner_resolve。
begin;

drop function if exists public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text);
-- asn_relay_partner_op（原定義：20261129800000_partner_op_resume_current_first.sql）
create or replace function public.asn_relay_partner_op(p_actor text, p_signed_user uuid, p_node text, p_name text, p_op text, p_new_name text, p_model text, p_note text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_l jsonb;
  v_topic text;
  v_id uuid;
  v_sid text;
  v_engine text;
  v_online boolean;
begin
  if p_op is null or p_op not in ('info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove')
     or p_name is null or char_length(p_name) not between 1 and 80 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_op = 'rename' and not public.asn_relay_launch_name_ok(p_new_name) then
    return jsonb_build_object('error', 'bad_name');
  end if;
  if p_op = 'model' and (p_model is null or p_model !~ '^[A-Za-z0-9._\[\]-]{1,60}$') then
    return jsonb_build_object('error', 'bad_model');
  end if;
  if p_op = 'handover' and p_note is not null and char_length(p_note) > 1000 then
    return jsonb_build_object('error', 'bad_note');
  end if;
  -- 呼叫節點與目標節點都要是簽章者的、同租戶
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select launcher, bell_topic into v_l, v_topic from relay.nodes
    where id = p_node and status = 'active' and tenant_id is not distinct from v_t
      and public.asn_user_owns_node(p_signed_user, p_node);
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_op = 'resume' then
    -- 喚醒：目標視窗已經關了（不能在名單上），用夥伴記錄裡的 session 在原本的資料夾接回同一段對話
    if p_name ~ '收發室$' then
      return jsonb_build_object('error', 'protected');
    end if;
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_name) and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'already_online');
    end if;
    -- 依「節點＋名字」找夥伴：目前的名字優先，其次 7 天內改掉的舊名（與寄信的解析同一套）
    select p.current_session, p.engine into v_sid, v_engine from relay.partners p
      where p.node = p_node and p.tenant_id is not distinct from v_t
        and (p.current_name = p_name
             or exists (select 1 from relay.partner_names pn where pn.partner_id = p.partner_id and pn.name = p_name and pn.renamed_at > now() - interval '7 days'))
      order by coalesce(p.current_name = p_name, false) desc, p.updated_at desc limit 1;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    if v_engine is not null and v_engine not in ('claude', 'pi') then
      return jsonb_build_object('error', 'not_claude');
    end if;
    if v_sid is null then
      return jsonb_build_object('error', 'no_session');
    end if;
    if v_l is null then
      return jsonb_build_object('error', 'no_launcher');
    end if;
    -- 那台電腦的 ASN 要在線（節點心跳或名單 3 分鐘內有回報），不然喚醒會卡到逾時
    select coalesce(n.last_seen_at > now() - relay.online_window(), false)
           or exists (select 1 from relay.roster r where r.node = p_node and r.seen_at > now() - relay.online_window())
      into v_online from relay.nodes n where n.id = p_node;
    if not coalesce(v_online, false) then
      return jsonb_build_object('error', 'device_offline');
    end if;
  else
    -- 目標名字 3 分鐘內要在名單上
    if not exists (select 1 from relay.roster where node = p_node and name = p_name and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'not_found');
    end if;
    -- 收發室與 ASN 自己的視窗不能動（電腦端執行前還會再擋一次）
    if exists (select 1 from relay.roster where node = p_node and name = p_name and engine = 'asn') or p_name ~ '收發室$' then
      return jsonb_build_object('error', 'protected');
    end if;
    -- 詳情是唯讀，不需要開放；其餘要那台電腦打開「允許遠端開視窗與管理視窗」（launcher 不為 null）
    if p_op <> 'info' and v_l is null then
      return jsonb_build_object('error', 'no_launcher');
    end if;
  end if;
  if p_op = 'rename' then
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_new_name) and seen_at > now() - relay.online_window())
       or exists (select 1 from relay.partner_ops where node = p_node and op = 'rename' and lower(new_name) = lower(p_new_name)
                  and (status in ('pending', 'taken') and created_at > now() - interval '10 minutes'
                       or status in ('ok', 'unconfirmed') and done_at > now() - interval '3 minutes')) then
      return jsonb_build_object('error', 'name_taken');
    end if;
  end if;
  if exists (select 1 from relay.partner_ops where node = p_node and lower(name) = lower(p_name)
             and status in ('pending', 'taken')
             -- #1908：換班進行中，本人按「關閉視窗」要能放行（卡死的出口）；只放行 close，其他動作照舊
             and not (p_op = 'close' and op = 'handover')
             -- 未完成的操作多久之內還算「進行中」：接班換手最長會跑到 15 分鐘，所以放寬到 20 分鐘；其他動作 10 分鐘
             and created_at > now() - case when op = 'handover' then interval '20 minutes' else interval '10 minutes' end) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.partner_ops where node = p_node and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.partner_ops (tenant_id, requested_by, node, name, op, session_id, new_name, model, note)
    values (v_t, p_actor, p_node, p_name, p_op,
            case when p_op = 'resume' then v_sid end,
            case when p_op = 'rename' then p_new_name end,
            case when p_op = 'model' then p_model end,
            case when p_op = 'handover' then nullif(p_note, '') end)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;
revoke all on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text) to service_role;

-- asn_relay_partner_ops（原定義：20261022120000_partner_ops.sql）
create or replace function public.asn_relay_partner_ops(p_actor text, p_signed_user uuid, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare v_t uuid; v_out jsonb;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'node', o.node, 'name', o.name, 'op', o.op,
      'status', case when o.status = 'pending' and o.created_at <= now() - interval '2 minutes' then 'failed' else o.status end,
      'detail', case when o.status = 'pending' and o.created_at <= now() - interval '2 minutes' then 'expired' else o.detail end,
      'result', o.result, 'created_at', o.created_at, 'done_at', o.done_at) order by o.created_at desc), '[]'::jsonb)
    into v_out from (
      select * from relay.partner_ops
      where tenant_id is not distinct from v_t and id = any(p_ids)
      order by created_at desc limit 20
    ) o;
  return jsonb_build_object('ops', v_out);
end;
$function$;
revoke all on function public.asn_relay_partner_ops(text, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_ops(text, uuid, uuid[]) to service_role;

-- asn_relay_partner_op_pending（原定義：20261022120000_partner_ops.sql）
create or replace function public.asn_relay_partner_op_pending(p_node text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare v_out jsonb;
begin
  update relay.partner_ops set status = 'failed', detail = 'expired', done_at = now()
    where node = p_node and status = 'pending' and created_at <= now() - interval '2 minutes';
  with t as (
    update relay.partner_ops set status = 'taken', taken_at = now()
      where node = p_node and status = 'pending'
      returning id, name, op, session_id, new_name, model, note, requested_by, created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'op', t.op, 'session_id', t.session_id, 'new_name', t.new_name, 'model', t.model, 'note', t.note,
      'requested_by', t.requested_by,
      'requested_by_label', (select n.name from relay.nodes n where n.id = t.requested_by),
      'created_at', t.created_at) order by t.created_at), '[]'::jsonb)
    into v_out from t;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_partner_op_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op_pending(text) to service_role;

-- asn_relay_partner_archive(text,uuid,text,text,text,boolean)（原定義：20261123120000_online_window.sql）
CREATE OR REPLACE FUNCTION public.asn_relay_partner_archive(p_actor text, p_signed_user uuid, p_node text, p_name text, p_partner_id text, p_archived boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_key text;
  v_name text := p_name;
  v_offline boolean;
begin
  if p_archived is null or p_node is null
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (p_name is null or char_length(p_name) not between 1 and 80)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t
                   and public.asn_user_owns_node(p_signed_user, p_node)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_partner_id is not null then
    -- 夥伴 ID：必須是這個租戶、這個節點上的夥伴；名字以夥伴現在的為準（沒有現名就用最近的舊名）
    select coalesce(p.current_name, (select n.name from relay.partner_names n where n.partner_id = p.partner_id order by n.renamed_at desc limit 1))
      into v_name from relay.partners p
      where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t;
    if not found or v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
    v_key := p_partner_id;
  else
    -- 沒帶夥伴 ID：名字若對得上這台的夥伴就用它的 ID（名單是用夥伴 ID 比對的），都對不上才用「節點＋名字」
    select p.partner_id into v_key from relay.partners p
      where p.node = p_node and p.current_name = p_name and p.tenant_id is not distinct from v_t limit 1;
    if v_key is null then
      v_key := 'n:' || p_node || '/' || p_name;
    end if;
  end if;
  if v_name ~ '收發室$' or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then
    return jsonb_build_object('error', 'protected');
  end if;
  if not p_archived then
    delete from relay.partner_archives where tenant_id is not distinct from v_t and key = v_key;
    return jsonb_build_object('ok', true, 'archived', false);
  end if;
  if p_partner_id is null and not exists (select 1 from relay.roster where node = p_node and name = p_name) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if (select count(*) from relay.partner_archives where tenant_id is not distinct from v_t) >= 500
     and not exists (select 1 from relay.partner_archives where tenant_id is not distinct from v_t and key = v_key) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  v_offline := not exists (select 1 from relay.roster where node = p_node and name = v_name and seen_at > now() - relay.online_window());
  insert into relay.partner_archives (tenant_id, key, node, name, was_offline, archived_by)
    values (v_t, v_key, p_node, v_name, v_offline, p_actor)
    on conflict (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key)
    do update set was_offline = excluded.was_offline, archived_by = excluded.archived_by, archived_at = now(), name = excluded.name;
  return jsonb_build_object('ok', true, 'archived', true);
end;
$function$;
revoke all on function public.asn_relay_partner_archive(text, uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_archive(text, uuid, text, text, text, boolean) to service_role;

commit;
