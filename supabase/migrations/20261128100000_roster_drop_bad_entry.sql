-- #2498 PR-2：名單裡有一筆不合規則，不再整份名單回 bad_request（整台電腦的夥伴從手機上消失），改成「只丟那一筆、其餘照收」。
-- asn_relay_roster 取自 20261117200000_roster_elevated.sql（之後沒有別的 migration 再改過它）；驗的規則一個字都沒改：
--   名單本身不是陣列或超過 100 筆＝照舊整份 bad_request；每一筆要是物件、name 是 1～60 字的字串、status 至多 20 字、cwd_label 至多 80 字，
--   不合的那一筆算不合規，只是現在只丟它，不拖累其他筆。
-- 回應：照原本成功格式 { count, changed, bell_topics }，不變；有丟東西時才多一個頂層鍵 dropped（沒丟任何一筆就完全不帶這個鍵，成功回應與改之前逐字相同）。
--   dropped 是字串陣列＝被丟掉那幾筆的原始名字：最多 20 筆（超過的不放、不另加欄位）、每筆截到 80 字（不是字串或沒帶名字＝空字串）。
--   舊版用戶端只讀 count／changed／bell_topics，多一個鍵會被忽略。
-- 部分不合規（至少收下一筆）：這支函式本來就是先刪整份名單再重寫，所以被丟掉那一筆對應的夥伴會從名單上消失（其餘各筆照常）。
-- 全部不合規（名單非空、一筆都收不進去）：不動資料庫裡現有的名單，回成功 { count:0, changed:false, bell_topics:[], dropped:[…] }。
--   理由：整台電腦的夥伴消失正是這張要修的問題，所以全部不合規時保留舊名單；部分消失則由電腦端用白話告訴使用者。
--   空陣列 [] 照舊是合法名單（清空）。
-- 授權、SECURITY DEFINER、search_path 都不動（create or replace 不改既有的 execute 授權）。
-- 回復：supabase/sql/rollback/20261128100000_roster_drop_bad_entry_down.sql（換回 20261117200000 的原文）。
-- 部署順序：migration → Edge（relay 把 dropped 轉給用戶端）。提早上任何一步都不會壞。
begin;

CREATE OR REPLACE FUNCTION public.asn_relay_roster(p_node text, p_agents jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_n int;
  v_old jsonb;
  v_new jsonb;
  v_changed boolean;
  v_tenant uuid;
  v_topics jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_out jsonb;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and (can_invite or can_roster)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_agents is null or jsonb_typeof(p_agents) <> 'array' or jsonb_array_length(p_agents) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- #2498：不合規則的那一筆只丟那一筆（規則與改之前相同），其餘照收；之後的處理都只看收下來的 p_agents
  select coalesce(jsonb_agg(c.v order by c.ord) filter (where c.reason is null), '[]'::jsonb),
         coalesce(jsonb_agg(left(coalesce(c.v->>'name', ''), 80) order by c.ord) filter (where c.reason is not null), '[]'::jsonb)
    into p_agents, v_dropped
    from (select a.v, a.ord,
                 case when jsonb_typeof(a.v) <> 'object' then 'not_object'
                      when jsonb_typeof(a.v->'name') is distinct from 'string' then 'bad_name'
                      when char_length(a.v->>'name') = 0 then 'empty'
                      when char_length(a.v->>'name') > 60 then 'too_long'
                      when char_length(coalesce(a.v->>'status', '')) > 20 then 'status_too_long'
                      when char_length(coalesce(a.v->>'cwd_label', '')) > 80 then 'cwd_label_too_long'
                 end as reason
            from jsonb_array_elements(p_agents) with ordinality as a(v, ord)) c;
  -- dropped 最多 20 筆（依原順序）
  select coalesce(jsonb_agg(d.x order by d.o), '[]'::jsonb) into v_dropped
    from (select e.x, e.o from jsonb_array_elements(v_dropped) with ordinality as e(x, o) order by e.o limit 20) d;
  -- 全部不合規（名單非空、一筆都收不下）：不動資料庫裡現有的名單，回成功＋dropped；空陣列 [] 不在此列，照舊清空
  if jsonb_array_length(p_agents) = 0 and jsonb_array_length(v_dropped) > 0 then
    return jsonb_build_object('count', 0, 'changed', false, 'bell_topics', '[]'::jsonb, 'dropped', v_dropped);
  end if;
  select coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''), coalesce(r.detail, '')) order by r.name), '[]'::jsonb)
    into v_old from relay.roster r where r.node = p_node;
  delete from relay.roster where node = p_node;
  insert into relay.roster (node, name, status, cwd_label, engine, detail, context_pct, mod_loaded, kind, receivable, model, hidden, elevated)
    select distinct on (a.v->>'name') p_node, a.v->>'name', nullif(a.v->>'status', ''), nullif(a.v->>'cwd_label', ''),
           case when a.v->>'engine' ~ '^[a-z][a-z0-9_-]{0,19}$' then a.v->>'engine' end,
           case when jsonb_typeof(a.v->'detail') = 'string' then nullif(left(btrim(a.v->>'detail'), 80), '') end,
           case when jsonb_typeof(a.v->'context_pct') = 'number' and (a.v->>'context_pct')::numeric between 0 and 100 then round((a.v->>'context_pct')::numeric)::smallint end,
           case when jsonb_typeof(a.v->'mod_loaded') = 'boolean' then (a.v->>'mod_loaded')::boolean end,
           case when jsonb_typeof(a.v->'kind') = 'string' and a.v->>'kind' ~ '^[a-z][a-z0-9_-]{0,19}$' then a.v->>'kind' else 'window' end,
           case when jsonb_typeof(a.v->'receivable') = 'boolean' then (a.v->>'receivable')::boolean else true end,
           case when jsonb_typeof(a.v->'model') = 'string' then nullif(left(btrim(a.v->>'model'), 60), '') end,
           case when jsonb_typeof(a.v->'hidden') = 'boolean' then (a.v->>'hidden')::boolean end,
           case when jsonb_typeof(a.v->'elevated') = 'boolean' and (a.v->>'elevated')::boolean then true end
    from jsonb_array_elements(p_agents) with ordinality as a(v, ord)
    order by a.v->>'name', a.ord desc;
  get diagnostics v_n = row_count;
  -- 0.2 E2／E4（#397）：橋回報的最後收信／忙碌時間（active_at，毫秒）寫進夥伴的最後活動時間
  update relay.partners p set last_active_at = t.at
    from (select a.v->>'name' as name, max(least(to_timestamp((a.v->>'active_at')::numeric::double precision / 1000), now())) as at
            from jsonb_array_elements(p_agents) a(v)
            where jsonb_typeof(a.v->'active_at') = 'number' and (a.v->>'active_at')::numeric between 1 and 9007199254740991
            group by a.v->>'name') t
    where p.node = p_node and p.current_name = t.name and t.at > now() - interval '30 days'
      and (p.last_active_at is null or p.last_active_at <= t.at - interval '10 seconds');
  select coalesce(jsonb_agg(jsonb_build_array(r.name, coalesce(r.status, ''), coalesce(r.detail, '')) order by r.name), '[]'::jsonb)
    into v_new from relay.roster r where r.node = p_node;
  v_changed := v_old is distinct from v_new;
  if v_changed then
    update relay.nodes set roster_bell_at = now()
      where id = p_node and (roster_bell_at is null or roster_bell_at < now() - interval '2 seconds')
      returning tenant_id into v_tenant;
    if found then
      select coalesce(jsonb_agg(distinct o.bell_topic), '[]'::jsonb) into v_topics
        from relay.nodes o
        where o.id <> p_node and o.status = 'active' and o.bell_topic is not null
          and o.tenant_id is not distinct from v_tenant
          and o.last_seen_at > now() - interval '10 minutes';
    end if;
  end if;
  v_out := jsonb_build_object('count', v_n, 'changed', v_changed, 'bell_topics', v_topics);
  if jsonb_array_length(v_dropped) > 0 then
    v_out := v_out || jsonb_build_object('dropped', v_dropped);
  end if;
  return v_out;
end;
$function$;

commit;
