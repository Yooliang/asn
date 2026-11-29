-- 回復 20261130100000_report_roster_mirror.sql：asn_relay_roster 換回套用前的版本（逐字取自 20261128100000_roster_drop_bad_entry.sql），
--   再刪掉 roster 的資料列與登記列（只刪 roster，其他 kind 不動）。
-- 提交前已開始的舊呼叫可能在刪除後又插入一列 roster（reports.kind 沒有外鍵）：套完再查一次，有就再刪。
--   select node from relay.reports where kind = 'roster';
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

revoke all on function public.asn_relay_roster(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_roster(text, jsonb) to service_role;

delete from relay.reports where kind = 'roster';
delete from relay.report_kinds where kind = 'roster';

commit;
