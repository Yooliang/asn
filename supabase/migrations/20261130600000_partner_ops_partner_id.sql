-- #2479 B3 管理夥伴視窗與封存收夥伴編號；只帶名字的呼叫照收，名字一律經 relay.partner_resolve 換成編號。
--  1. relay.partner_ops 多一欄 partner_id（可空）。舊列不回填，原樣放著。
--  2. asn_relay_partner_op 多一個選填參數 p_partner_id（預設 null）。先刪 8 個參數的簽章再建 9 個參數的
--     （直接建會變成同名兩支、8 個參數的呼叫分不出要叫哪一支）。
--     帶了：以編號為準、名字不看。要是目標節點、同租戶的夥伴；目標名字取它目前的名字（目前沒有名字時，只有喚醒沿用
--     7 天內最後用的名字，其他動作回 not_found；那個名字現在是另一位夥伴的，不論在不在線，喚醒回 name_taken、不下發）。
--     之後的檢查（名單、保護名單、開放、撞名、忙碌、每小時上限）和只帶名字時同一套；忙碌另外也看同一個夥伴編號有沒有未完成的操作。
--     沒帶：照上一版（20261129800000），多做的只有把名字換成編號記在那一筆上（喚醒以外只認目前的名字，換不到就是空的）。
--     只帶名字喚醒時和上一版不同的兩點（都來自改用 relay.partner_resolve）：
--     (a) 沒有任何夥伴現在叫這個名字、而且不只一位在 7 天內用過它，改挑最後用這個名字的那位（和寄信解析相同）；上一版挑 updated_at 最新的。
--     (b) 租戶過濾移到挑人之後：先挑出一位（不看租戶），那位不是呼叫者租戶的就回 not_found；上一版先濾租戶再挑。
--  3. asn_relay_partner_ops、asn_relay_partner_op_pending 的每一筆多回 partner_id（可能是 null）。其餘照上一版（20261022120000，改名為 asn_）。
--  4. asn_relay_partner_archive：簽章不變（本來就收 p_partner_id）。只帶名字時改經 relay.partner_resolve（只認目前的名字），結果和上一版（20261123120000）相同。
-- 結構只加欄位與參數：不改主鍵、不刪列刪欄、套用時不轉換、不改寫任何既有資料。security definer、search_path、權限照原函式。
-- 部署順序：先本 migration、再 relay 函式。舊 relay 函式只送 8 個參數，照常可用。
-- 回復：supabase/sql/rollback/20261130600000_partner_ops_partner_id_down.sql（要在 20261130500000 與更早各支的回復檔之前跑）
begin;

alter table relay.partner_ops add column if not exists partner_id text;

-- asn_relay_partner_op（原定義：20261129800000_partner_op_resume_current_first.sql）
drop function if exists public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text);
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
    if v_name ~ '收發室$' then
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
    -- 那台電腦的 ASN 要在線（節點心跳或名單 3 分鐘內有回報），不然喚醒會卡到逾時
    select coalesce(n.last_seen_at > now() - relay.online_window(), false)
           or exists (select 1 from relay.roster r where r.node = p_node and r.seen_at > now() - relay.online_window())
      into v_online from relay.nodes n where n.id = p_node;
    if not coalesce(v_online, false) then
      return jsonb_build_object('error', 'device_offline');
    end if;
  else
    -- 目標名字 3 分鐘內要在名單上
    if not exists (select 1 from relay.roster where node = p_node and name = v_name and seen_at > now() - relay.online_window()) then
      return jsonb_build_object('error', 'not_found');
    end if;
    -- 收發室與 ASN 自己的視窗不能動（電腦端執行前還會再擋一次）
    if exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') or v_name ~ '收發室$' then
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
      'id', o.id, 'node', o.node, 'name', o.name, 'partner_id', o.partner_id, 'op', o.op,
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
      returning id, name, partner_id, op, session_id, new_name, model, note, requested_by, created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'partner_id', t.partner_id, 'op', t.op, 'session_id', t.session_id, 'new_name', t.new_name, 'model', t.model, 'note', t.note,
      'requested_by', t.requested_by,
      'requested_by_label', (select n.name from relay.nodes n where n.id = t.requested_by),
      'created_at', t.created_at) order by t.created_at), '[]'::jsonb)
    into v_out from t;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_partner_op_pending(text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_op_pending(text) to service_role;

-- asn_relay_partner_archive（原定義：20261123120000_online_window.sql）
create or replace function public.asn_relay_partner_archive(p_actor text, p_signed_user uuid, p_node text, p_name text, p_partner_id text, p_archived boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t uuid;
  v_key text;
  v_name text := p_name;
  v_offline boolean;
begin
  if p_archived is null or p_node is null
     or (p_partner_id is not null and p_partner_id !~ '^p_[0-9a-f]{20}$')
     or (p_partner_id is null and (v_name is null or char_length(v_name) not between 1 and 80)) then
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
    -- 沒帶夥伴 ID：名字經唯一出口換成編號（只認目前的名字），要是同租戶的夥伴（名單是用夥伴 ID 比對的）；換不到才用「節點＋名字」
    v_key := relay.partner_resolve(p_node, v_name, true);
    select p.partner_id into v_key from relay.partners p
      where p.partner_id = v_key and p.tenant_id is not distinct from v_t;
    if v_key is null then
      v_key := 'n:' || p_node || '/' || v_name;
    end if;
  end if;
  if v_name ~ '收發室$' or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then
    return jsonb_build_object('error', 'protected');
  end if;
  if not p_archived then
    delete from relay.partner_archives where tenant_id is not distinct from v_t and key = v_key;
    return jsonb_build_object('ok', true, 'archived', false);
  end if;
  if p_partner_id is null and not exists (select 1 from relay.roster where node = p_node and name = v_name) then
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
