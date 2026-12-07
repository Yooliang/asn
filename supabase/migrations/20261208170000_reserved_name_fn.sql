-- #2813 第 2 張：「這是系統通知寄件名（以『收發室』結尾）」這條規則在資料庫收成單一本體 public.asn_relay_is_reserved_name。
-- 之前 asn_relay_partner_op（兩處）與 asn_relay_partner_archive（一處）各自內嵌 `~ '收發室$'`；現在它們改呼叫本體，判斷結果與之前完全相同：
--   本體 ＝ p_name ~ '收發室$'（名字是空值時回 false；原本內嵌寫法在 if 裡空值也等同不成立）。
--   刻意不做的事：不加「ASN 通知」、不做正規化（TS 本體 reserved_sender.ts 有，那是行為變更，另案）；兩邊已知差異記在測試檔。
-- 兩支函式除了那三處條件，簽章、屬性、權限、其餘邏輯逐字照上一版（asn_relay_partner_op、asn_relay_partner_archive 的上一版都在 20261130600000_partner_ops_partner_id.sql）。
-- 結構只新增一支函式；不改資料表、不動任何既有資料。部署沒有順序要求。
-- 回復：supabase/sql/rollback/20261208170000_reserved_name_fn_down.sql
begin;

create or replace function public.asn_relay_is_reserved_name(p_sender text)
 returns boolean
 language sql
 immutable
 security definer
 set search_path to ''
as $function$
  select coalesce(p_sender ~ '收發室$', false);
$function$;
revoke all on function public.asn_relay_is_reserved_name(text) from public, anon, authenticated;
grant execute on function public.asn_relay_is_reserved_name(text) to service_role;

-- asn_relay_partner_op（原定義：20261130600000_partner_ops_partner_id.sql；只換兩處「名字以收發室結尾」的條件）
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

-- asn_relay_partner_archive（原定義：20261130600000_partner_ops_partner_id.sql；只換一處「名字以收發室結尾」的條件）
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
  if public.asn_relay_is_reserved_name(v_name) or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then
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
