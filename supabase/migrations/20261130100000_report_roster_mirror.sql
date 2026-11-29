-- #2161 2d-2：視窗名單回報（roster）由後台鏡寫進回報匯流排（只做後台；用戶端、relay 函式、畫面都不改，沒有任何讀端改讀新表）。
-- 內容：
--   1. relay.report_kinds 登記 kind「roster」。enabled=false：asn_relay_report／asn_relay_report_get 還不收也不給讀；
--      鏡寫是函式內直接寫表，不受它影響。用戶端改走 report 時才打開，打開前要跟舊路徑的檢查和大小上限對齊。
--   2. asn_relay_roster 以 20261128100000_roster_drop_bad_entry.sql 的版本整支重寫，簽章、回傳值、授權、原有判斷與寫入不變，
--      只在門鈴區塊之後、組回傳值之前多寫一列 relay.reports (node, 'roster')，內容取自寫完後的 relay.roster。
--      沒權限、bad_request、非空名單整批被丟掉這三種提早返回不鏡寫；空陣列（清空）會鏡寫成空名單。
--      鏡寫包在自己的子交易：失敗只記資料庫警告（節點代號與 sqlstate），舊表寫入與回傳值照舊。
--      鏡寫不經 asn_relay_report：不做頻率限制、不計入 relay.report_rate、不敲門鈴。
--      舊名包裝 irori_relay_roster 不動（它呼叫 asn_relay_roster，一樣會鏡寫）。
-- 已知限制：鎖等待以外原因造成的語句逾時仍會讓整支取消；不回填，各台下一次回報前新表沒有列。
-- 回復：supabase/sql/rollback/20261130100000_report_roster_mirror_down.sql
begin;

insert into relay.report_kinds (kind, mode, spec, validator, max_bytes, keepalive_seconds, min_interval_seconds, read_scope, enabled)
  values ('roster', 'snapshot',
    '{"fields":{"agents":{"type":"array","max":100,"of":{"type":"object","fields":{"name":{"type":"string","max":60},"status":{"type":"string","max":20},"cwd_label":{"type":"string","max":80},"engine":{"type":"string","max":20},"detail":{"type":"string","max":80},"context_pct":{"type":"int","min":0,"max":100},"mod_loaded":{"type":"bool"},"kind":{"type":"string","max":20},"receivable":{"type":"bool"},"model":{"type":"string","max":60},"hidden":{"type":"bool"},"elevated":{"type":"bool"}},"required":["name"]}}},"required":["agents"],"allow_email":["name","status","cwd_label","detail","model"],"allow_secret":["name","status","cwd_label","engine","detail","kind","model"]}'::jsonb,
    null, 262144, 30, 5, 'self', false)
  on conflict (kind) do nothing;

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
  v_payload jsonb;
  v_lock_timeout text;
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
  -- #2161 2d-2：鏡寫進回報匯流排（一台一列）；內容取自寫完後的 relay.roster，不用傳進來的 p_agents
  begin
    -- 語句逾時 when others 接不到；把等鎖上限設成 1 秒，等太久就變成接得到的錯誤。失敗時這個設定跟著子交易回復。
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    -- 只帶規格列的 12 欄，值是 null 的鍵省略；沒有列時是空陣列
    select jsonb_build_object('agents', coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'name', r.name, 'status', r.status, 'cwd_label', r.cwd_label, 'engine', r.engine, 'detail', r.detail, 'context_pct', r.context_pct,
             'mod_loaded', r.mod_loaded, 'kind', r.kind, 'receivable', r.receivable, 'model', r.model, 'hidden', r.hidden, 'elevated', r.elevated)) order by r.name), '[]'::jsonb))
      into v_payload from relay.roster r where r.node = p_node;
    -- hash、size 的算法與 asn_relay_report 相同；payload、changed_at 只有 hash 改變才換新（沒變就不重寫大欄位）
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'roster', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = case when r.hash = excluded.hash then r.payload else excluded.payload end,
          hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    -- 只帶節點代號與 sqlstate，不帶名單內容或錯誤訊息原文
    raise warning 'roster 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  v_out := jsonb_build_object('count', v_n, 'changed', v_changed, 'bell_topics', v_topics);
  if jsonb_array_length(v_dropped) > 0 then
    v_out := v_out || jsonb_build_object('dropped', v_dropped);
  end if;
  return v_out;
end;
$function$;

revoke all on function public.asn_relay_roster(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_roster(text, jsonb) to service_role;

commit;
