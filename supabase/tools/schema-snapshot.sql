-- 唯讀：只有一個 select，回一列一欄 snapshot（json）。schema-check.mjs 拿同一支分別問
-- 「照 migration 套出來的資料庫」和正式庫，再逐項比（asn#2798）。只看 public、relay。
select json_build_object(
  'functions', (
    select coalesce(json_object_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
                                    -- 指紋：本體（去掉 CR）、回傳型別、security definer、函式層級的設定（search_path 等）
                                    md5(concat_ws('|', replace(p.prosrc, chr(13), ''), pg_get_function_result(p.oid),
                                                  p.prosecdef::text, array_to_string(p.proconfig, ',')))), '{}'::json)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'relay') and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  ),
  'columns', (
    select coalesce(json_object_agg(n.nspname || '.' || c.relname || '.' || a.attname,
                                    format_type(a.atttypid, a.atttypmod)
                                    || case when a.attnotnull then ' not null' else '' end
                                    || coalesce(' default ' || pg_get_expr(ad.adbin, ad.adrelid), '')), '{}'::json)
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
    where n.nspname in ('public', 'relay') and c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped
  ),
  'indexes', (
    select coalesce(json_object_agg(n.nspname || '.' || ic.relname,
                                    pg_get_indexdef(x.indexrelid) || case when x.indisvalid then '' else ' [invalid]' end), '{}'::json)
    from pg_index x
    join pg_class ic on ic.oid = x.indexrelid
    join pg_class t on t.oid = x.indrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname in ('public', 'relay') and t.relkind in ('r', 'm', 'p') and ic.relkind in ('i', 'I')
  ),
  'constraints', (
    select coalesce(json_object_agg(n.nspname || '.' || c.relname || '.' || con.conname, pg_get_constraintdef(con.oid)), '{}'::json)
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'relay') and con.contype <> 'n'
  )
) as snapshot;
