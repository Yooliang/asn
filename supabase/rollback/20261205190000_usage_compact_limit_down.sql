-- 回復 20261205190000_usage_compact_limit.sql（#2728 用量列自動交接次數）：只回復這一版，不碰別版。
--  1. 兩支被重寫的函式（asn_relay_partner_usage_put、relay.partner_usage_json）換回 20261205163000_usage_since_reset.sql 的原文（#2731 最終版，權限一併原樣）。
--  2. relay.partner_sessions.usage_compact_limit 欄位刪掉：已存的自動交接次數跟著消失（沒有別的資料依賴它）。
-- 順序：先換函式、再刪欄位（函式不再引用欄位之後才刪）。
-- #2731 的 usage_pruned、觸發器、asn_relay_partner_usage_since 與 asn_relay_list 本張沒動，這裡也不碰；其他 usage_ 開頭的欄位與已存的用量保留。
-- 回復後電腦端與 Edge 若仍送 compact_limit，換回之後的函式不認得這個欄位、直接略過，不會出錯。
begin;

-- asn_relay_partner_usage_put(text,jsonb)（原定義：20261205163000_usage_since_reset.sql）
create or replace function public.asn_relay_partner_usage_put(p_node text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_reason text;
  v_reasons jsonb := '[]'::jsonb;
  v_written int := 0;
  v_same int := 0;
  v_new bigint;
  v_out bigint;
  v_cache bigint;
  v_sub bigint;
  v_compact integer;
  v_age numeric;
  v_n int;
begin
  if p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 一列一列檢查：壞的那一列只丟那一列（記下原因代碼），好的照寫。欄位缺少時 jsonb_typeof 是 null，
  -- 所以用 coalesce 與 case 逐層判斷（缺欄位也算壞格式）；數字轉型一定在型別確認之後
  for m in select * from jsonb_array_elements(p_rows) loop
    v_reason := case
      when coalesce(jsonb_typeof(m), '') <> 'object' then 'not_object'
      when coalesce(jsonb_typeof(m->'session_id'), '') <> 'string' or (m->>'session_id') !~ '^[A-Za-z0-9_-]{8,80}$' then 'bad_session'
      when coalesce(jsonb_typeof(m->'new_tokens'), '') <> 'number' or (m->>'new_tokens')::numeric not between 0 and 1000000000000 then 'bad_new'
      when coalesce(jsonb_typeof(m->'output_tokens'), '') <> 'number' or (m->>'output_tokens')::numeric not between 0 and 1000000000000 then 'bad_output'
      when coalesce(jsonb_typeof(m->'cache_read_tokens'), '') <> 'number' or (m->>'cache_read_tokens')::numeric not between 0 and 1000000000000 then 'bad_cache_read'
      when coalesce(jsonb_typeof(m->'sub_tokens'), '') <> 'number' or (m->>'sub_tokens')::numeric not between 0 and 1000000000000 then 'bad_sub'
      when coalesce(jsonb_typeof(m->'compact'), '') <> 'number' or (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'
      when coalesce(jsonb_typeof(m->'age_s'), '') <> 'number' or (m->>'age_s')::numeric not between 0 and 604800 then 'bad_age'
      else null
    end;
    if v_reason is null then
      v_new := floor((m->>'new_tokens')::numeric);
      v_out := floor((m->>'output_tokens')::numeric);
      v_cache := floor((m->>'cache_read_tokens')::numeric);
      v_sub := floor((m->>'sub_tokens')::numeric);
      v_compact := floor((m->>'compact')::numeric);
      v_age := (m->>'age_s')::numeric;
      -- 只更新這台節點自己的夥伴；數字有變、換了電腦、從沒寫過或距上次寫入超過 10 分鐘才寫
      update relay.partner_sessions s
         set usage_new = v_new, usage_out = v_out, usage_cache_read = v_cache, usage_sub = v_sub, usage_compact = v_compact,
             usage_node = p_node, usage_at = now() - make_interval(secs => v_age::double precision), usage_seen_at = now()
        from relay.partners p
       where p.partner_id = s.partner_id and p.node = p_node and s.session_id = m->>'session_id'
         and (s.usage_seen_at is null or s.usage_seen_at < now() - interval '10 minutes'
              or s.usage_node is distinct from p_node
              or s.usage_new is distinct from v_new or s.usage_out is distinct from v_out
              or s.usage_cache_read is distinct from v_cache or s.usage_sub is distinct from v_sub
              or s.usage_compact is distinct from v_compact);
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_written := v_written + 1;
        -- #2731 起算點只降不升：這位夥伴有起算點、而且新的「全部」加 usage_pruned 比起算點小（同一段對話的用量被往下校準）才降到「全部」加 usage_pruned；
        -- 被修剪的舊對話已由 usage_pruned 補回，不會掉到這裡。沒掉（或沒有起算點、或這段對話還沒有用量）一個 UPDATE 都不做。
        -- 「全部」用 relay.partner_usage_json 的 total，與名單同一個算法；用主鍵找那一列
        update relay.partners q
           set usage_since_base = t.total + coalesce(q.usage_pruned, 0)
          from (select x.partner_id, (relay.partner_usage_json(x.partner_id) ->> 'total')::bigint as total
                  from relay.partner_sessions s2
                  join relay.partners x on x.partner_id = s2.partner_id
                 where s2.session_id = m->>'session_id' and x.node = p_node and x.usage_since_base is not null) t
         where q.partner_id = t.partner_id and t.total + coalesce(q.usage_pruned, 0) < q.usage_since_base;
      elsif exists (select 1 from relay.partner_sessions s join relay.partners p on p.partner_id = s.partner_id
                     where p.node = p_node and s.session_id = m->>'session_id') then
        v_same := v_same + 1;
      else
        v_reason := 'no_partner';
      end if;
    end if;
    if v_reason is not null then
      v_reasons := v_reasons || jsonb_build_array(v_reason);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'written', v_written, 'unchanged', v_same)
    || case when jsonb_array_length(v_reasons) > 0
         then jsonb_build_object('dropped', jsonb_array_length(v_reasons), 'dropped_reasons', v_reasons)
         else '{}'::jsonb end;
end;
$function$;
revoke all on function public.asn_relay_partner_usage_put(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_usage_put(text, jsonb) to service_role;

-- relay.partner_usage_json(text)（原定義：20261205163000_usage_since_reset.sql）
create or replace function relay.partner_usage_json(p_partner text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select jsonb_build_object(
           'here', c.usage_new + c.usage_out,
           'cache_read', c.usage_cache_read,
           'sub', c.usage_sub,
           'compact', c.usage_compact,
           'before', b.v,
           'age_s', greatest(0, floor(extract(epoch from now() - c.usage_at)))::bigint,
           'device', coalesce(nd.name, c.usage_node),
           'total', c.usage_new + c.usage_out + b.v,
           'first_at', f.v,
           'since_at', p.usage_since_at,
           'since_total', case when p.usage_since_at is null then null
                               else greatest(0, c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0) - coalesce(p.usage_since_base, 0)) end)
    from relay.partner_sessions c
    join relay.partners p on p.partner_id = c.partner_id and p.current_session = c.session_id
    left join relay.nodes nd on nd.id = c.usage_node
    cross join lateral (select coalesce(sum(coalesce(o.usage_new, 0) + coalesce(o.usage_out, 0)), 0)::bigint as v
                          from relay.partner_sessions o
                         where o.partner_id = c.partner_id and o.session_id <> c.session_id and o.usage_at is not null) b
    cross join lateral (select min(x.started_at) as v from relay.partner_sessions x
                         where x.partner_id = c.partner_id and x.usage_at is not null) f
   where c.partner_id = p_partner and c.usage_at is not null;
$function$;
revoke all on function relay.partner_usage_json(text) from public, anon, authenticated;

-- 本張新增的欄位
alter table relay.partner_sessions
  drop column if exists usage_compact_limit;

commit;
