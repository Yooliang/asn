// #2813 第 2 張：「以收發室結尾」收成資料庫單一本體 asn_relay_is_reserved_name（20261208170000_reserved_name_fn.sql）
// 靜態：只新增一支函式、重定義兩支；兩支與上一版只差指定的行；回復檔本體逐字＝上一版。
// 實跑（pglite，沒裝就略過）：本體對共用案例中「單純結尾」的子集逐筆一致；兩支函式行為不變；回復檔套用後回到內嵌寫法。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, read, files, skip, PC } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261208170000_reserved_name_fn.sql'
const PREV = '20261130600000_partner_ops_partner_id.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const prev = read(PREV)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const OP = 'asn_relay_partner_op'
const ARCHIVE = 'asn_relay_partner_archive'
const FN = 'asn_relay_is_reserved_name'
// 兩支函式本張只准改的行（舊 → 新）
const CHANGES = {
  [OP]: [
    ["    if v_name ~ '收發室$' then", '    if public.asn_relay_is_reserved_name(v_name) then'],
    ["    if exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') or v_name ~ '收發室$' then",
      "    if exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') or public.asn_relay_is_reserved_name(v_name) then"],
  ],
  [ARCHIVE]: [
    ["  if v_name ~ '收發室$' or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then",
      "  if public.asn_relay_is_reserved_name(v_name) or exists (select 1 from relay.roster where node = p_node and name = v_name and engine = 'asn') then"],
  ],
}

test('靜態：版本號沒撞；只新增一支函式、重定義兩支；兩支與上一版只差指定的行', () => {
  assert.equal(files.filter(f => f.startsWith('20261208170000_')).length, 1)
  const c = code(mig)
  assert.equal(c.match(/create or replace function /gi).length, 3)
  assert.equal(c.match(new RegExp(`create or replace function public\\.${FN}\\(`, 'gi')).length, 1)
  for (const name of [OP, ARCHIVE]) {
    // 本張之前最後一次定義就是 PREV
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function public.${name}(`))
    assert.equal(defines.at(-1), PREV, `${name} 本張之前最後一次定義`)
    const a = body(prev, name).split('\n')
    const b = body(mig, name).split('\n')
    assert.equal(b.length, a.length, `${name} 行數不變`)
    const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y)
    assert.deepEqual(diff, CHANGES[name], `${name} 只差指定的行`)
    // 簽章、屬性、權限同上一版
    assert.equal(body(mig, name).split(/as \$function\$/i)[0], body(prev, name).split(/as \$function\$/i)[0])
  }
  assert.doesNotMatch(code(mig).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /\b(drop|truncate|delete from|update relay|alter table|create table)\b/i)
})

test('靜態：本體屬性與權限；回復檔先換回兩支函式、最後才刪本體，兩支逐字＝上一版', () => {
  const head = body(mig, FN).split(/as \$function\$/i)[0]
  assert.match(head, /language sql/i)
  assert.match(head, /immutable/i)
  assert.match(head, /security definer\s+set search_path to ''/i)
  assert.match(code(mig), new RegExp(`revoke all on function public\\.${FN}\\(text\\) from public, anon, authenticated;`))
  assert.match(code(mig), new RegExp(`grant execute on function public\\.${FN}\\(text\\) to service_role;`))
  assert.doesNotMatch(code(mig), /grant [^;]*to (anon|authenticated|public)/i)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261208170000_reserved_name_fn_down\.sql/m)
  for (const name of [OP, ARCHIVE]) assert.equal(body(down, name), body(prev, name), `${name} 回復檔逐字＝上一版`)
  const c = code(down)
  assert.equal(c.match(/create or replace function /gi).length, 2)
  assert.deepEqual(c.match(/^drop .*$/gim), [`drop function if exists public.${FN}(text);`])
  assert.ok(c.indexOf(`drop function if exists public.${FN}`) > c.lastIndexOf('create or replace function'), '先換回兩支、最後才刪本體')
  assert.doesNotMatch(c, new RegExp(FN + '\\(v_name'), '回復檔的兩支不再呼叫本體')
})

// 共用案例：只挑「原樣就以收發室結尾」與「完全不含收發室結尾」的子集對 SQL 斷言；其餘是 TS 才有的正規化與「ASN 通知」
const cases = JSON.parse(fs.readFileSync(new URL('../functions/_shared/reserved_sender_cases.json', import.meta.url), 'utf8'))
const plainEnd = cases.reserved.filter(n => n.endsWith('收發室'))
const SQL_DIFF = cases.reserved.filter(n => !n.endsWith('收發室'))

test('共用案例：單純結尾的子集有東西，且與 SQL 本體前提一致', () => {
  assert.ok(plainEnd.length >= 4, '子集不是空的')
  assert.ok(SQL_DIFF.length > 0)
  assert.ok(cases.ordinary.every(n => !n.endsWith('收發室')), '一般名字都不是單純結尾')
})

async function db() { return boot(f => f <= F) }
const reserved = (d, name) => one(d, 'public.asn_relay_is_reserved_name($1)', [name])

test('本體：共用案例中單純結尾的逐筆為真、一般名字逐筆為假；空值為假', { skip }, async () => {
  const d = await db()
  for (const n of plainEnd) assert.equal(await reserved(d, n), true, JSON.stringify(n))
  for (const n of cases.ordinary) assert.equal(await reserved(d, n), false, JSON.stringify(n))
  assert.equal(await reserved(d, null), false)
  assert.equal(await reserved(d, ''), false)
  assert.equal(await reserved(d, '收發室工具人'), false)
})

test('本體：權限只給 service_role', { skip }, async () => {
  const d = await db()
  const r = await rows(d, `select has_function_privilege('anon', 'public.asn_relay_is_reserved_name(text)', 'execute') a,
    has_function_privilege('authenticated', 'public.asn_relay_is_reserved_name(text)', 'execute') u,
    has_function_privilege('service_role', 'public.asn_relay_is_reserved_name(text)', 'execute') s`)
  assert.deepEqual(r[0], { a: false, u: false, s: true })
})

const U1 = '11111111-1111-1111-1111-111111111111'
const op = (d, name, o = 'info') => one(d, 'public.asn_relay_partner_op($1, $2, $3, $4, $5, null, null, null)', [PC, U1, PC, name, o])
const archive = (d, name) => one(d, 'public.asn_relay_partner_archive($1, $2, $3, $4, null, true)', [PC, U1, PC, name])

async function seeded() {
  const d = await db()
  await d.exec(`insert into relay.roster(node, name, engine) values ('${PC}','小文','claude'), ('${PC}','家用收發室','claude'), ('${PC}','收發室工具人','claude')`)
  return d
}

test('行為不變：以收發室結尾的名字，管理與封存都回 protected（含喚醒）；一般名字照常', { skip }, async () => {
  const d = await seeded()
  assert.equal((await op(d, '家用收發室')).error, 'protected')
  assert.equal((await op(d, '家用收發室', 'close')).error, 'protected')
  assert.equal((await op(d, '家用收發室', 'resume')).error, 'protected')
  assert.equal((await archive(d, '家用收發室')).error, 'protected')
  assert.ok((await op(d, '小文')).id, '一般名字照常')
  assert.ok((await op(d, '收發室工具人', 'info')).id, '不是結尾的名字不擋')
  assert.equal((await archive(d, '小文')).ok, true)
  assert.equal((await archive(d, '收發室工具人')).ok, true)
})

test('回復檔：兩支函式換回內嵌寫法、本體刪掉，行為仍是 protected', { skip }, async () => {
  const d = await seeded()
  await d.exec(down)
  const src = await rows(d, `select proname, prosrc from pg_proc where proname in ('asn_relay_partner_op','asn_relay_partner_archive','asn_relay_is_reserved_name') order by proname`)
  assert.deepEqual(src.map(r => r.proname), ['asn_relay_partner_archive', 'asn_relay_partner_op'])
  for (const r of src) { assert.ok(r.prosrc.includes("'收發室$'"), r.proname); assert.ok(!r.prosrc.includes(FN), r.proname) }
  assert.equal((await op(d, '家用收發室')).error, 'protected')
  assert.equal((await archive(d, '家用收發室')).error, 'protected')
  assert.ok((await op(d, '小文')).id)
})
