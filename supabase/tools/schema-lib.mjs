// 對帳工具的函式庫（asn#2798）；要執行的是 schema-check.mjs。測試的資料庫共用檔也從這裡拿 migration。
// 做法：把全部 migration 依檔名套進 pglite（記憶體內 Postgres）得到「應該長怎樣」，同一支目錄查詢
// （schema-snapshot.sql）再問正式庫，逐項比。不解析 SQL 文字：改名、動態改本體、同名多載在文字上算不準。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DIR = new URL('../migrations/', import.meta.url)
export const SNAPSHOT_SQL = new URL('./schema-snapshot.sql', import.meta.url)
const SECTIONS = ['functions', 'columns', 'indexes', 'constraints']
const LABEL = { functions: '函式', columns: '欄位', indexes: '索引', constraints: '約束' }
export const INVALID_MARK = ' [invalid]'
const KIND = { missing: '正式庫沒有', different: '正式庫是別的版本', invalid: '正式庫的索引無效（建到一半失敗），要刪掉重建', extra: '應該已經拿掉、正式庫還在' }

export const SUPABASE_STUBS = `create role service_role; create role anon; create role authenticated; create schema auth;
  create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
  create schema storage;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`

export const migrationFiles = () => fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
export const readMigration = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
export const runnable = sql => sql.replace(/create extension if not exists \w+[^;]*;/g, '')

/** 依序套用，回 { schema: 最後的樣子, origin: 每一項是哪支定成現在這樣, removed: 哪支拿掉的 } */
export async function expectedSchema(PGlite, files, read = readMigration) {
  const query = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    const snap = async () => (await db.query(query)).rows[0].snapshot
    let schema = await snap()
    const origin = new Map(), removed = new Map()
    for (const f of files) {
      await db.exec(runnable(read(f)))
      const next = await snap()
      for (const s of SECTIONS) {
        for (const [key, value] of Object.entries(next[s])) if (schema[s][key] !== value) { origin.set(`${s} ${key}`, f); removed.delete(`${s} ${key}`) }
        for (const key of Object.keys(schema[s])) if (!(key in next[s])) removed.set(`${s} ${key}`, f)
      }
      schema = next
    }
    return { schema, origin, removed }
  } finally { await db.close() }
}

export function compare({ schema, origin, removed }, actual) {
  const out = []
  for (const s of SECTIONS) {
    for (const [key, value] of Object.entries(schema[s])) {
      const kind = !(key in actual[s]) ? 'missing' : actual[s][key] === value ? null : actual[s][key] === value + INVALID_MARK ? 'invalid' : 'different'
      if (kind) out.push({ section: s, key, kind, file: origin.get(`${s} ${key}`) })
    }
    for (const key of Object.keys(actual[s])) {
      const file = removed.get(`${s} ${key}`)
      if (file && !(key in schema[s])) out.push({ section: s, key, kind: 'extra', file })
    }
  }
  return out
}

export function report(diff) {
  if (!diff.length) return '一致：這份程式的 migration 在正式庫看得到的部分都套齊了。'
  const files = [...new Set(diff.map(d => d.file))].sort()
  const lines = files.flatMap(f => [f, ...diff.filter(d => d.file === f).map(d => `  ${LABEL[d.section]} ${d.key}：${KIND[d.kind]}`)])
  return [`不一致 ${diff.length} 項，牽涉 ${files.length} 支 migration。先處理完，不要發 relay 函式。`, ...lines].join('\n')
}

const queryLinked = file => execSync(`npx --no-install supabase db query --linked -o json -f "${file}"`, {
  cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
})

/** 問正式庫。讀不懂、是空的、少一塊都丟錯：不能把「沒查到」當成「一致」或「全缺」 */
export function actualSchema(run = queryLinked) {
  const out = run(fileURLToPath(SNAPSHOT_SQL))
  const body = JSON.parse(out.slice(out.search(/[[{]/)))
  let snap = (Array.isArray(body) ? body : body.rows)?.[0]?.snapshot
  if (typeof snap === 'string') snap = JSON.parse(snap)
  if (!SECTIONS.every(s => Object.keys(snap?.[s] ?? {}).length > 0)) throw new Error('查回來的結果是空的或少了一塊')
  return snap
}
