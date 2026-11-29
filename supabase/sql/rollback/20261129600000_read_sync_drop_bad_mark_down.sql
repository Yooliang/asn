-- 回復 20261129600000_read_sync_drop_bad_mark.sql（#2511）：asn_relay_read_sync 換回上一版（20261023080000_read_sync.sql）原文。
-- 回復後壞一筆又整批回 bad_request（先全部檢查再寫），與改之前相同。沒有改資料表、沒有新增函式，所以沒有別的要還原。
-- Edge 那段不用先換回（資料庫回 bad_request 時 Edge 照舊轉成 400；新 Edge 會先把壞的那一筆丟掉，所以平常也送不出壞的）。
begin;

create or replace function public.asn_relay_read_sync(p_actor text, p_signed_user uuid, p_marks jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  m jsonb;
  v_ms numeric;
begin
  if p_signed_user is null or p_actor is null
     or not exists (select 1 from relay.nodes where id = p_actor and status = 'active' and public.asn_user_owns_node(p_signed_user, p_actor)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_marks is null or jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 100 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  -- 先全部檢查再寫，壞一筆就整批不寫
  for m in select * from jsonb_array_elements(p_marks) loop
    -- 欄位缺少時 jsonb_typeof 會是 null（比較結果不成立），所以一律用 coalesce 與 case 逐層判斷，缺欄位也算壞格式
    if coalesce(jsonb_typeof(m), '') <> 'object' or coalesce(jsonb_typeof(m->'key'), '') <> 'string' or coalesce(jsonb_typeof(m->'at'), '') <> 'number' then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if char_length(m->>'key') not between 3 and 140 or (m->>'at')::numeric <= 0 or (m->>'at')::numeric > 4102444800000 then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  -- 每個帳號最多 2000 個對話鍵（只擋新增，已有的照常更新）
  if (select count(*) from relay.read_marks where user_id = p_signed_user) >= 2000
     and exists (select 1 from jsonb_array_elements(p_marks) e
                 where not exists (select 1 from relay.read_marks r where r.user_id = p_signed_user and r.key = e->>'key')) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  for m in select * from jsonb_array_elements(p_marks) loop
    v_ms := (m->>'at')::numeric;
    insert into relay.read_marks (user_id, key, read_at)
      values (p_signed_user, m->>'key', least(to_timestamp(v_ms / 1000.0), now() + interval '5 minutes'))
      on conflict (user_id, key) do update
        set read_at = greatest(relay.read_marks.read_at, excluded.read_at),
            updated_at = case when excluded.read_at > relay.read_marks.read_at then now() else relay.read_marks.updated_at end;
  end loop;
  -- 信件只留 90 天，超過的已讀位置也沒有用
  delete from relay.read_marks where user_id = p_signed_user and updated_at < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'marks', coalesce((
    select jsonb_object_agg(key, floor(extract(epoch from read_at) * 1000)::bigint) from relay.read_marks where user_id = p_signed_user
  ), '{}'::jsonb));
end;
$function$;
revoke all on function public.asn_relay_read_sync(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_read_sync(text, uuid, jsonb) to service_role;

commit;
