-- #2161 第④塊（縮小版）：「這台電腦在不在線」收成一支函式 relay.node_online，開新夥伴、夥伴管理鈕、喚醒夥伴共用。
-- 規則：ASN 程式的在線回報（relay.asn_presence）新鮮，或夥伴名單回報（relay.roster.seen_at）新鮮，就算在線；兩個都舊才離線。
--   新鮮門檻是 relay.online_window()。節點的 last_seen_at（任何帶節點金鑰的請求都會更新，含指令列）不再算。
-- 改到的兩支函式：
--   asn_relay_launchers：電腦清單的 online 改呼叫 relay.node_online（上一版：20261126110000_launch_model.sql，只換那一行）。
--   asn_relay_partner_op：喚醒前「那台電腦在線」改呼叫 relay.node_online（上一版：20261208170000_reserved_name_fn.sql，只換那一段）。
-- 簽章、屬性、權限、回傳欄位、錯誤代碼都不變，舊版用戶端照常。不改資料表、不動任何既有資料。部署沒有順序要求。
-- 不在範圍：asn_relay_list 的節點 online、雲端代理清單、設備取代、門鈴。
-- 回復：supabase/rollback/20261208190000_node_online_rule_down.sql
begin;

create or replace function relay.node_online(p_node text)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select exists (select 1 from relay.asn_presence p where p.node = p_node and p.updated_at > now() - relay.online_window())
      or exists (select 1 from relay.roster r where r.node = p_node and r.seen_at > now() - relay.online_window());
$function$;
revoke all on function relay.node_online(text) from public, anon, authenticated;
grant execute on function relay.node_online(text) to service_role;

-- asn_relay_launchers（原定義：20261126110000_launch_model.sql；只換 online 那一行）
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
      'online', relay.node_online(n.id)) order by n.id), '[]'::jsonb)
    into v_mach from relay.nodes n
    where n.status = 'active' and (n.launcher is not null or n.platform is not null or n.launch_closed_reason is not null)
      and n.tenant_id is not distinct from v_t;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'node', l.node, 'profile', l.profile, 'name', l.name, 'cwd', l.cwd,
      'status', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes' then 'failed' else l.status end,
      'detail', case when l.status = 'pending' and l.created_at <= now() - interval '2 minutes'
                     then '機器橋 2 分鐘內沒有取走（電腦可能沒開或橋沒在跑）' else l.detail end,
      'created_at', l.created_at, 'done_at', l.done_at, 'model', l.model, 'model_used', l.model_used) order by l.created_at desc), '[]'::jsonb)
    into v_recent from (
      select * from relay.launches
      where tenant_id is not distinct from v_t
        and ((p_ids is null and created_at > now() - interval '7 days') or id = any(p_ids))
      order by created_at desc limit 30
    ) l;
  return jsonb_build_object('machines', v_mach, 'launches', v_recent);
end;
$function$;

-- asn_relay_partner_op（原定義：20261208170000_reserved_name_fn.sql；只換喚醒的「那台電腦在線」判斷）
create or replace function public.asn_relay_partner_op(p_actor text, p_signed_user uuid, p_node text, p_name text, p_op text, p_new_name text, p_model text, p_note text, p_partner_id text default null)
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
  v_name text := p_name; -- 目標視窗的名字；帶了夥伴編號就換成那位夥伴的，呼叫端給的名字不看
  v_pid text;
begin
  if p_op is null or p_op not in ('info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove')
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (v_name is null or char_length(v_name) not between 1 and 80)) then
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
  if p_partner_id is not null then
    -- 帶夥伴編號：要是目標節點、同租戶的夥伴；名字以它目前的名字為準
    select p.partner_id, p.current_name, p.current_session, p.engine into v_pid, v_name, v_sid, v_engine from relay.partners p
      where p.partner_id = p_partner_id and p.node = p_node and p.tenant_id is not distinct from v_t;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    -- 名字讓出去了：只有喚醒沿用 7 天內最後用的名字（和只帶名字時認舊名的期限相同）；其他動作要目前有名字
    if v_name is null and p_op = 'resume' then
      select n.name into v_name from relay.partner_names n
        where n.partner_id = v_pid and n.renamed_at > now() - interval '7 days'
        order by n.renamed_at desc, n.name limit 1;
      -- 那個名字現在是另一位夥伴的（在不在線都算）就不喚醒：名字和寄給它的信留在現在這位身上
      if relay.partner_resolve(p_node, v_name, true) is not null then
        return jsonb_build_object('error', 'name_taken');
      end if;
    end if;
    if v_name is null then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;
  if p_op = 'resume' then
    -- 喚醒：目標視窗已經關了（不能在名單上），用夥伴記錄裡的 session 在原本的資料夾接回同一段對話
    if public.asn_relay_is_reserved_name(v_name) then
      return jsonb_build_object('error', 'protected');
    end if;
    if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(v_name) and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'already_online');
    end if;
    if p_partner_id is null then
      -- 只帶名字：經名字換夥伴編號的唯一出口（目前的名字優先，其次 7 天內改掉的舊名；與寄信的解析同一套）
      v_pid := relay.partner_resolve(p_node, v_name);
      select p.partner_id, p.current_session, p.engine into v_pid, v_sid, v_engine from relay.partners p
        where p.partner_id = v_pid and p.tenant_id is not distinct from v_t;
      if not found then
        return jsonb_build_object('error', 'not_found');
      end if;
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
    -- 那台電腦的 ASN 要在線（規則只在 relay.node_online），不然喚醒會卡到逾時
    v_online := relay.node_online(p_node);
    if not coalesce(v_online, false) then
      return jsonb_build_object('error', 'device_offline');
    end if;
  else
    -- 目標名字 3 分鐘內要在名單上
    if not exists (select 1 from relay.roster where node = p_node and name = v_name and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'not_found');
    end if;
    -- 收發室與 ASN 自己的視窗不能動（電腦端執行前還會再擋一次）
    if exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') or public.asn_relay_is_reserved_name(v_name) then
      return jsonb_build_object('error', 'protected');
    end if;
    -- 詳情是唯讀，不需要開放；其餘要那台電腦打開「允許遠端開視窗與管理視窗」（launcher 不為 null）
    if p_op <> 'info' and v_l is null then
      return jsonb_build_object('error', 'no_launcher');
    end if;
    if p_partner_id is null then
      -- 只帶名字：目標是名單上現在叫這個名字的視窗，只認目前的名字；沒有夥伴資料就留空
      v_pid := relay.partner_resolve(p_node, v_name, true);
      select p.partner_id into v_pid from relay.partners p
        where p.partner_id = v_pid and p.tenant_id is not distinct from v_t;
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
  -- 沒帶夥伴編號時後面那個比較不成立，只看名字
  if exists (select 1 from relay.partner_ops where node = p_node and (lower(name) = lower(v_name) or partner_id = p_partner_id)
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
  insert into relay.partner_ops (tenant_id, requested_by, node, name, op, session_id, new_name, model, note, partner_id)
    values (v_t, p_actor, p_node, v_name, p_op,
            case when p_op = 'resume' then v_sid end,
            case when p_op = 'rename' then p_new_name end,
            case when p_op = 'model' then p_model end,
            case when p_op = 'handover' then nullif(p_note, '') end,
            v_pid)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;
revoke all on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text) to service_role;

commit;
