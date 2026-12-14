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
const mig = read('../migrations/20261128200000_partner_sync_drop_bad_entry.sql')
const down = read('../rollback/20261128200000_partner_sync_drop_bad_entry_down.sql')
const base = read('../migrations/20261022000100_partner_id.sql')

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

test('靜態：規則 1～4 的邏輯行（從同一個節點一次一個起）照原文，只換掉記舊名的兩個 insert', () => {
  const lines = f => {
    const s = fnOf(f, 'asn_relay_partner_sync_core')
    const end = ["return jsonb_build_object('partners', v_out);", "v_result := jsonb_build_object('partners', v_out);"].map(e => s.indexOf(e)).find(i => i > 0)
    return s.slice(s.indexOf('-- 同一個節點的同步一次一個'), end).split('\n').map(l => norm(l).replace(/,$/, '')).filter(l => l && !l.startsWith('--'))
  }
  const replaced = l => l.startsWith('insert into relay.partner_names') // 原本直接插的那兩行，改成先更新、沒有才插（去重）
  const mine = lines(mig)
  let at = 0
  for (const l of lines(liveBase)) {
    if (replaced(l)) continue
    const i = mine.indexOf(l, at)
    assert.ok(i >= 0, `原文這一行在新函式裡不見了（或順序變了）：${l}`)
    at = i + 1
  }
})

test('靜態：佔位與去重都在——讓出現名發生在處理收下條目之前；記舊名前先更新同一筆', () => {
  const f = fnOf(mig, 'asn_relay_partner_sync_core')
  assert.ok(f.indexOf('p.current_session = any (v_released)') > 0 && f.indexOf('p.current_session = any (v_released)') < f.indexOf('for w in'))
  assert.ok(f.includes("a.v->>'released' = 'true'"))
  assert.ok(f.includes("c.reason <> 'released'"), 'released 標記不算 dropped')
  assert.ok(f.includes('update relay.partner_names n set renamed_at = now()'))
  assert.ok(f.includes('update relay.partner_names set renamed_at = now() where partner_id = v_pid and name = v_p.current_name;'))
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

// ---- #2507 二審：被丟掉那位的身分要佔著位子，同名新視窗不能接走它的編號 ----
// Edge 對被丟的條目（帶合規對話編號的）多送 { released: true, session_id }，這裡照 Edge 送出的樣子寫
const S1 = 'sess-0001-aaaa', S2 = 'sess-0002-bbbb', S3 = 'sess-0003-cccc'
const rel = sid => ({ released: true, session_id: sid })
const idOf = (r, name) => r.partners.find(p => p.name === name)?.partner_id
const oldNames = async db => (await db.query('select partner_id, name from relay.partner_names order by partner_id, name')).rows

test('實跑 ①：西川情境——被丟 → 新視窗用舊名 → 原本那位改回合規名：兩個視窗最後編號不同，重複上傳舊名紀錄不增加', { skip }, async () => {
  const db = await boot()
  const r0 = await sync(db, [{ name: '甲', session_id: S1 }, { name: '乙', session_id: S2 }])
  const id1 = idOf(r0, '甲'), id2 = idOf(r0, '乙')
  // 甲（S1）改成超長被丟，新視窗（S3）取名「甲」
  const r1 = await sync(db, [{ name: '乙', session_id: S2 }, { name: '甲', session_id: S3 }, rel(S1)])
  assert.equal(r1.dropped, undefined, 'released 標記不算 dropped')
  const id3 = idOf(r1, '甲')
  assert.notEqual(id3, id1, '新視窗不能接走被丟那位的編號')
  assert.equal(idOf(r1, '乙'), id2)
  // 被丟期間重複上傳 10 次：舊名紀錄不增加
  const before = (await oldNames(db)).length
  for (let i = 0; i < 10; i++) await sync(db, [{ name: '乙', session_id: S2 }, { name: '甲', session_id: S3 }, rel(S1)])
  assert.equal((await oldNames(db)).length, before, '被丟期間重複上傳，舊名紀錄不增加')
  // 原本那位改成合規名「甲三」：認回自己的編號；新視窗維持自己的
  const all = [{ name: '甲三', session_id: S1 }, { name: '乙', session_id: S2 }, { name: '甲', session_id: S3 }]
  const r2 = await sync(db, all)
  assert.equal(idOf(r2, '甲三'), id1)
  assert.equal(idOf(r2, '甲'), id3)
  assert.notEqual(idOf(r2, '甲三'), idOf(r2, '甲'))
  const after = (await oldNames(db)).length
  for (let i = 0; i < 10; i++) {
    const r = await sync(db, all)
    assert.equal(idOf(r, '甲三'), id1)
    assert.equal(idOf(r, '甲'), id3)
  }
  assert.equal((await oldNames(db)).length, after, '回來之後重複上傳，舊名紀錄不增加')
})

test('實跑 ②：被丟期間沒有新視窗用舊名，原本那位改回來：編號不變，舊名只記一筆', { skip }, async () => {
  const db = await boot()
  const id1 = idOf(await sync(db, [{ name: '甲', session_id: S1 }, { name: '乙', session_id: S2 }]), '甲')
  for (let i = 0; i < 5; i++) await sync(db, [{ name: '乙', session_id: S2 }, rel(S1)])
  assert.deepEqual(await oldNames(db), [{ partner_id: id1, name: '甲' }], '讓出現名記一筆舊名，重複上傳不再記')
  const back = await sync(db, [{ name: '甲', session_id: S1 }, { name: '乙', session_id: S2 }])
  assert.equal(idOf(back, '甲'), id1, '改回原名，編號不變')
  const other = await sync(db, [{ name: '丙', session_id: S1 }, { name: '乙', session_id: S2 }])
  assert.equal(idOf(other, '丙'), id1, '改成別的合規名也認回原編號')
  assert.equal((await db.query('select count(*)::int c from relay.partners')).rows[0].c, 2, '沒有多出夥伴')
})

test('實跑 ③：被丟的條目沒帶對話編號——照現行做法（不處理，也不多送 released）', { skip }, async () => {
  const db = await boot()
  const id1 = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
  const r = await sync(db, [{ name: LONG }, { name: '甲', session_id: S3 }])
  assert.deepEqual(r.dropped, [LONG.slice(0, 80)])
  assert.equal(idOf(r, '甲'), id1, '沒有對話編號就不知道是誰，同名照舊視為同一位（現行做法）')
})

test('實跑 ③b：released 的編號沒有夥伴在用、或這一輪收下的條目也用同一個編號：什麼都不讓出', { skip }, async () => {
  const db = await boot()
  const id1 = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
  const r = await sync(db, [{ name: '甲', session_id: S1 }, rel(S1), rel(S2)])
  assert.equal(idOf(r, '甲'), id1)
  assert.deepEqual(await oldNames(db), [], '沒有讓出、沒有記舊名')
})

test('實跑 ③c：讓出現名只動本機節點——另一台電腦有同一個對話編號的夥伴，不會被讓名', { skip }, async () => {
  const db = await boot()
  await db.exec(`insert into relay.nodes values ('N2', gen_random_uuid(), 'active')`)
  const syncOn = async (node, ws) => (await db.query('select public.asn_relay_partner_sync_core($1, $2::jsonb) r', [node, JSON.stringify(ws)])).rows[0].r
  // 兩台電腦各有一位夥伴，剛好用同一個對話編號
  const idN1 = idOf(await syncOn('N1', [{ name: '甲', session_id: S1 }]), '甲')
  const idN2 = idOf(await syncOn('N2', [{ name: '乙', session_id: S1 }]), '乙')
  // N1 上傳時那位被丟（released S1）：只讓出 N1 自己那位的現名
  await syncOn('N1', [rel(S1)])
  const cur = async node => (await db.query('select current_name from relay.partners where node = $1', [node])).rows.map(x => x.current_name)
  assert.deepEqual(await cur('N2'), ['乙'], '另一台電腦的夥伴現名不變')
  assert.deepEqual(await oldNames(db), [{ partner_id: idN1, name: '甲' }], '只有本機那位記了舊名')
  assert.notEqual(idN1, idN2)
})

const clockMoved = async () => {
  const at = Date.now()
  while (Date.now() === at) await new Promise(r => setTimeout(r, 1))
}
const withCoarseClock = async (ms, run) => {
  const real = Date.now
  Date.now = () => Math.floor(real() / ms) * ms
  try { return await run() } finally { Date.now = real }
}

test('實跑 ④：舊名紀錄去重——兩位夥伴名字來回換 10 輪，紀錄不隨上傳增加（改之前每輪多 2 筆）', { skip }, () => withCoarseClock(20, async () => {
  const swap = async db => {
    const upload = async ws => { await clockMoved(); await sync(db, ws) }
    await upload([{ name: '甲', session_id: S1 }, { name: '乙', session_id: S2 }])
    for (let i = 0; i < 10; i++) {
      await upload([{ name: '乙', session_id: S1 }, { name: '甲', session_id: S2 }])
      await upload([{ name: '甲', session_id: S1 }, { name: '乙', session_id: S2 }])
    }
    return (await oldNames(db)).length
  }
  assert.ok(await swap(await boot()) <= 4, '兩位各兩個名字，最多 4 筆')
  assert.ok(await swap(await boot(false)) > 20, '改之前就會一直累積（確認這個測試抓得到問題）')
}))

test('實跑：回復腳本把函式換回舊行為（有壞的一筆整份被拒）', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.deepEqual(await sync(db, [{ name: '甲' }, { name: LONG }]), { error: 'bad_request' })
})
