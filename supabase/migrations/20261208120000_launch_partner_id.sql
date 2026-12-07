-- #2903 第 3 張（後台）：手機開新夥伴時，後台先替這個視窗預留夥伴編號。
-- 規則（只寫規則）：
--   * 預留的編號只記在開窗請求那一列（relay.launches.partner_id），不寫 relay.partners、不寫 relay.partner_claims。
--     所以開窗失敗、逾時、被取消都不會留下任何夥伴列，不需要清理，所有列表函式都不用改。
--   * 電腦端第一次用這個編號上報真的視窗（partner_sync 帶 partner_id、後台沒人用過）時，既有規則「照它建夥伴」才建出夥伴列。
--   * 只有目標電腦的啟動設定摘要裡、被選的 profile 引擎確定是 claude（且不是經 pi）時才預留；查不到引擎就不預留。
--   * 編號格式與電腦發的相同（p_ 加 20 個小寫十六進位字元）；重抽到 relay.partners、relay.launches、relay.partner_claims 都沒有為止。
--   * asn_relay_launch（10 參數版）：回應多 partner_id（有預留才有）。簽章、屬性、權限都不動。
--   * asn_relay_launch_pending：每筆指令多帶 partner_id（有才帶）。其餘函式原樣。
--   * 7 參數版（舊 Edge 的一般開窗）與 9 參數版不動：7 參數版不預留；9 參數版是 10 參數版的薄包裝，所以會預留。新 Edge 一律呼叫 10 參數版。
-- 部署順序：migration → Edge 函式 → 用戶端；舊電腦收到多出來的欄位會忽略，照舊用自己的編號上報。
-- 退回：supabase/rollback/20261208120000_launch_partner_id_down.sql
begin;

alter table relay.launches add column if not exists partner_id text;
alter table relay.launches drop constraint if exists launches_partner_id_check;
alter table relay.launches add constraint launches_partner_id_check check (partner_id is null or partner_id ~ '^p_[0-9a-f]{20}$');
create unique index if not exists launches_partner_id_uidx on relay.launches (partner_id) where partner_id is not null;

create or replace function public.asn_relay_launch(p_actor text, p_node text, p_profile text, p_name text, p_cwd text, p_first text, p_signed_user uuid, p_pi_provider text, p_pi_model text, p_model text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_l jsonb;
  v_topic text;
  v_max int;
  v_id uuid;
  v_t uuid;
  v_pid text;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or public.asn_user_owns_node(p_signed_user, p_actor));
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select launcher, bell_topic into v_l, v_topic from relay.nodes
    where id = p_node and status = 'active' and tenant_id is not distinct from v_t;
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_l is null then
    return jsonb_build_object('error', 'no_launcher');
  end if;
  if not public.asn_relay_launch_name_ok(p_name) then
    return jsonb_build_object('error', 'bad_name');
  end if;
  if p_profile is null or not exists (select 1 from jsonb_array_elements(v_l->'profiles') p where p->>'id' = p_profile) then
    return jsonb_build_object('error', 'bad_profile');
  end if;
  if p_cwd is null or not exists (select 1 from jsonb_array_elements_text(v_l->'cwd_allow') c where c = p_cwd) then
    return jsonb_build_object('error', 'bad_cwd');
  end if;
  if p_first is not null and char_length(p_first) > 4000 then
    return jsonb_build_object('error', 'bad_first_message');
  end if;
  -- 指定型號：model 與 pi 欄位不並存；格式走統一規則
  if p_model is not null and (p_pi_provider is not null or p_pi_model is not null or not relay.valid_model_id(p_model)) then
    return jsonb_build_object('error', 'bad_model');
  end if;
  -- 經 pi 的提供者與模型：兩個都給或都不給；各自走統一規則
  if (p_pi_provider is null) <> (p_pi_model is null)
     or (p_pi_provider is not null and not (relay.valid_model_id(p_pi_provider) and relay.valid_model_id(p_pi_model))) then
    return jsonb_build_object('error', 'bad_pi_model');
  end if;
  -- 目標電腦沒有能力旗標 launch_model: true：不會用 model，一律明確回錯誤，不准悄悄改用預設型號
  if p_model is not null and (v_l->'launch_model') is distinct from 'true'::jsonb then
    return jsonb_build_object('error', 'model_unsupported');
  end if;
  if exists (select 1 from relay.roster where node = p_node and lower(name) = lower(p_name) and seen_at > now() - relay.online_window())
     or exists (select 1 from relay.launches where node = p_node and lower(name) = lower(p_name)
                and (status in ('pending', 'taken') and created_at > now() - interval '10 minutes'
                     or status in ('ok', 'unconfirmed') and done_at > now() - interval '3 minutes')) then
    return jsonb_build_object('error', 'name_taken');
  end if;
  v_max := coalesce((v_l->>'max_per_hour')::int, 6);
  if (select count(*) from relay.launches where node = p_node and created_at > now() - interval '1 hour') >= v_max then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  -- 預留夥伴編號：只在被選的 profile 引擎確定是 claude（且不經 pi）時；只記在這一列，不寫夥伴表
  if p_pi_provider is null and exists (select 1 from jsonb_array_elements(v_l->'profiles') p where p->>'id' = p_profile and p->>'engine' = 'claude') then
    loop
      v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
      exit when not exists (select 1 from relay.partners where partner_id = v_pid)
            and not exists (select 1 from relay.launches where partner_id = v_pid)
            and not exists (select 1 from relay.partner_claims where partner_id = v_pid);
    end loop;
  end if;
  insert into relay.launches (requested_by, node, profile, name, cwd, first_message, tenant_id, pi_provider, pi_model, model, partner_id)
    values (p_actor, p_node, p_profile, p_name, p_cwd, nullif(p_first, ''), v_t, p_pi_provider, p_pi_model, p_model, v_pid)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic)
    || case when v_pid is null then '{}'::jsonb else jsonb_build_object('partner_id', v_pid) end;
end;
$function$;

-- 取件：每筆多帶 partner_id（有才帶）；本體照 20261126110000，只多這一欄
create or replace function public.asn_relay_launch_pending(p_node text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_out jsonb;
begin
  update relay.launches set status = 'failed', detail = '機器橋 2 分鐘內沒有取走（電腦可能沒開或橋沒在跑）', done_at = now()
    where node = p_node and status = 'pending' and created_at <= now() - interval '2 minutes';
  with t as (
    update relay.launches set status = 'taken', taken_at = now()
      where node = p_node and status = 'pending'
      returning id, requested_by, profile, name, cwd, first_message, created_at, pi_provider, pi_model, model, partner_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'requested_by', t.requested_by, 'profile', t.profile, 'name', t.name, 'cwd', t.cwd,
      'first_message', t.first_message, 'created_at', t.created_at, 'pi_provider', t.pi_provider, 'pi_model', t.pi_model,
      'model', t.model) || case when t.partner_id is null then '{}'::jsonb else jsonb_build_object('partner_id', t.partner_id) end
      order by t.created_at), '[]'::jsonb)
    into v_out from t;
  return v_out;
end;
$function$;

commit;
