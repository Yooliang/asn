// #2505 migration 20261128200000_partner_sync_drop_bad_entry.sql：夥伴編號同步名單裡有一筆名字不合規則，只丟那一筆、其餘照收，
// 回應多列 dropped（字串陣列＝被丟掉的名字，最多 20 筆、每筆 80 字；沒丟就不帶這個鍵）。
// 1. 靜態：驗的規則一個字沒改（名單層級 100 筆；每筆物件、name 字串 1～60、無控制字元）；授權屬性不動；回復腳本是原文。
// 2. 實跑（pglite；沒裝略過）：一筆壞＋兩筆好 → 兩筆建夥伴、dropped 列出那筆；全部正常 → 回應與改之前逐字相同；全部壞 → 成功、沒有夥伴被動；
//    dropped 截斷與上限；規則 1～4 照舊；回復腳本換回舊行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../supabase/migrations/20261128200000_partner_sync_drop_bad_entry.sql')
const down = read('../supabase/sql/rollback/20261128200000_partner_sync_drop_bad_entry_down.sql')
const base = read('../supabase/migrations/20261022000100_partner_id.sql')

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', sql.toLowerCase().indexOf('as $function$', i))
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase() // 大小寫不分（原函式的關鍵字是小寫、新寫的是大寫）
// 線上的本體是 partner_id.sql 的函式經兩次改名（irori_relay_partner_sync → _core → asn_ 名稱）
const liveBase = fnOf(base, 'irori_relay_partner_sync').replace('irori_relay_partner_sync', 'asn_relay_partner_sync_core')

test('靜態：只換 asn_relay_partner_sync_core 一個函式；不動資料表、不改授權；屬性與原本相同', () => {
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|grant |revoke /i)
  assert.match(c, /^begin;$/m)
  assert.match(c, /^commit;$/m)
  const head = f => fnOf(f, 'asn_relay_partner_sync_core').split(/as \$function\$/i)[0]
  assert.equal(norm(head(mig)), norm(head(liveBase)))
})

test('靜態：驗的規則沒放寬——名單層級（陣列、100 筆）不變，每筆的檢查（物件、name 字串 1～60、無控制字元）都還在', () => {
  const f = fnOf(mig, 'asn_relay_partner_sync_core')
  assert.ok(f.includes("jsonb_typeof(p_windows) <> 'array' or jsonb_array_length(p_windows) > 100"))
  assert.ok(f.includes("jsonb_typeof(a.v) <> 'object'"))
  assert.ok(f.includes("jsonb_typeof(a.v->'name') is distinct from 'string'"))
  assert.ok(f.includes("char_length(a.v->>'name') not between 1 and 60"))
  assert.ok(f.includes("(a.v->>'name') ~ '[[:cntrl:]]'"))
  assert.ok(f.includes('limit 20'))
  assert.ok(f.includes("left(c.v->>'name', 80)"))
})

test('靜態：規則 1～4 與後半段（從同一個節點一次一個起）與原文逐字相同', () => {
  const tail = f => {
    const s = fnOf(f, 'asn_relay_partner_sync_core')
    const end = ["return jsonb_build_object('partners', v_out);", "v_result := jsonb_build_object('partners', v_out);"].map(e => s.indexOf(e)).find(i => i > 0)
    return norm(s.slice(s.indexOf('-- 同一個節點的同步一次一個'), end))
  }
  assert.equal(tail(mig), tail(liveBase))
})

test('靜態：回復腳本的函式與原文逐字相同', () => {
  assert.equal(norm(fnOf(down, 'asn_relay_partner_sync_core')), norm(liveBase))
  assert.match(code(down), /^begin;$/m)
  assert.match(code(down), /^commit;$/m)
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()

async function boot(apply = true) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active');
    create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, from_agent text, to_node text, to_agent text, body text);
    insert into relay.nodes values ('N1', gen_random_uuid(), 'active');`)
  await db.exec(base.replace(/create extension if not exists pg_cron;[\s\S]*?\$\$\);\n/, ''))
  await db.exec('alter function public.irori_relay_partner_sync(text, jsonb) rename to asn_relay_partner_sync_core')
  if (apply) await db.exec(mig)
  return db
}
const sync = async (db, ws) => (await db.query('select public.asn_relay_partner_sync_core($1, $2::jsonb) r', ['N1', JSON.stringify(ws)])).rows[0].r
const names = async db => (await db.query('select current_name from relay.partners order by current_name')).rows.map(x => x.current_name)
const LONG = 'x'.repeat(61)

test('實跑：一筆超長名字＋兩筆正常 → 兩筆建夥伴、dropped 列出那一筆、整體回成功', { skip }, async () => {
  const db = await boot()
  const r = await sync(db, [{ name: '甲', session_id: 'sess-0001-aaaa' }, { name: LONG }, { name: '乙' }])
  assert.equal(r.error, undefined)
  assert.deepEqual(r.partners.map(p => p.name), ['甲', '乙'])
  assert.deepEqual(r.dropped, [LONG])
  assert.deepEqual(await names(db), ['乙', '甲'])
})

test('實跑：這份名單在改之前的定義上整份被拒（拿掉修正會紅）', { skip }, async () => {
  const db = await boot(false)
  assert.deepEqual(await sync(db, [{ name: '甲' }, { name: LONG }, { name: '乙' }]), { error: 'bad_request' })
  assert.deepEqual(await names(db), [])
})

test('實跑：全部正常 → 回應與改之前同一個形狀（只有 partners，沒有 dropped）', { skip }, async () => {
  const list = [{ name: 'A', session_id: 'sess-0001-aaaa', engine: 'claude' }, { name: 'B' }]
  const r = await sync(await boot(), list)
  assert.deepEqual(Object.keys(r), ['partners'])
  assert.deepEqual(r.partners.map(p => p.name), ['A', 'B'])
  assert.deepEqual(Object.keys(await sync(await boot(), [])), ['partners'], '空名單照舊成功')
})

test('實跑：各種壞法各自丟那一筆、其餘照收；名字不是字串＝空字串', { skip }, async () => {
  const db = await boot()
  const r = await sync(db, [{ name: '好的' }, 'str', null, { status: 'x' }, { name: 5 }, { name: '' }, { name: LONG }, { name: 'a\nb' }, { name: 'y'.repeat(60) }])
  assert.deepEqual(r.partners.map(p => p.name), ['好的', 'y'.repeat(60)])
  assert.deepEqual(r.dropped, ['', '', '', '', '', LONG.slice(0, 80), 'a\nb'])
})

test('實跑：dropped 每筆最多 80 字、最多 20 筆', { skip }, async () => {
  const db = await boot()
  const r = await sync(db, [{ name: '好' }, { name: 'z'.repeat(100000) }, ...Array.from({ length: 29 }, (_, i) => ({ name: 'q'.repeat(100 + i) }))])
  assert.equal(r.partners.length, 1)
  assert.equal(r.dropped.length, 20)
  assert.ok(r.dropped.every(n => n.length === 80))
})

test('實跑：全部都壞 → 成功、partners 空、dropped 列全部，不動任何夥伴', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ name: '原有的' }])
  const r = await sync(db, [{ name: LONG }, { name: '' }])
  assert.deepEqual(r, { partners: [], dropped: [LONG.slice(0, 80), ''] })
  assert.deepEqual(await names(db), ['原有的'])
})

test('實跑：規則 1～4 照舊（同 session 改名、同名換 session、同名重複跳過），夾一筆壞的也一樣', { skip }, async () => {
  const db = await boot()
  const A = (await sync(db, [{ name: '甲', session_id: 'sess-0001-aaaa' }])).partners[0].partner_id
  const r = await sync(db, [{ name: LONG }, { name: '乙', session_id: 'sess-0001-aaaa' }, { name: '丁' }, { name: '丁' }])
  assert.deepEqual(r.partners, [{ name: '乙', partner_id: A }], '同 session 改名；同名兩個的丁不處理')
  assert.deepEqual(r.dropped, [LONG.slice(0, 80)])
})

test('實跑：名單層級的檢查照舊——不是陣列、超過 100 筆整份 bad_request；節點不存在照舊 not_found', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await sync(db, { name: 'A' }), { error: 'bad_request' })
  assert.deepEqual(await sync(db, Array.from({ length: 101 }, (_, i) => ({ name: 'n' + i }))), { error: 'bad_request' })
  assert.deepEqual((await db.query(`select public.asn_relay_partner_sync_core('沒有', '[]'::jsonb) r`)).rows[0].r, { error: 'not_found' })
})

test('實跑：回復腳本把函式換回舊行為（有壞的一筆整份被拒）', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.deepEqual(await sync(db, [{ name: '甲' }, { name: LONG }]), { error: 'bad_request' })
})
