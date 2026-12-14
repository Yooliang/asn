// #2728 用量列「自動交接次數」的後台：20261205190000_usage_compact_limit.sql
// 靜態：只加一個可空欄位（relay.partner_sessions.usage_compact_limit）、重寫兩支函式（用量寫入、用量物件），其餘逐字承接 #2731 的 20261205163000；
//   回復檔把兩支函式逐字換回 20261205163000 的原文、再刪新欄位，不碰 #2731 的觸發器、欄位與起算函式；名單函式不動。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
// 數字約定：測試裡每段對話都用 u() 的預設用量，新送出 1000 加輸出 200 ＝ 1200；「全部」＝各對話的新送出加輸出合計。
// #2731 自己的行為（起算、修剪補回、降起算點）由 usage_since_reset_sql.test.mjs 管；這裡只補「本張沒弄壞」的抽查。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, PC2, P, S, T1, U1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261205190000_usage_compact_limit.sql'
const PREV = '20261205163000_usage_since_reset.sql' // 本張重寫的兩支函式，本張之前最後一次定義的檔（#2731）
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()
const verbatim = s => s.split('\n').map(l => l.trimEnd()).join('\n')
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
/** 拿掉恰好一處（不是零處、也不是多處），回傳拿掉之後的字串 */
const dropOnce = (s, piece) => {
  const i = s.indexOf(piece)
  assert.ok(i >= 0, `找不到：${piece}`)
  assert.equal(s.indexOf(piece, i + 1), -1, `不只一處：${piece}`)
  return s.slice(0, i) + s.slice(i + piece.length)
}
const PUT = 'public.asn_relay_partner_usage_put'
const JSON_FN = 'relay.partner_usage_json'

test('靜態：版本號不撞、比 #2731 那張大；只加一個可空 smallint 欄位、只重寫兩支函式；權限與屬性照 #2731；不刪不轉', () => {
  assert.equal(files.filter(f => f.startsWith('20261205190000_')).length, 1, '版本號沒撞')
  assert.ok(Number(F.slice(0, 14)) > Number(PREV.slice(0, 14)), '版號大於 #2731 那張（20261205163000）')
  assert.ok(files.indexOf(F) > files.indexOf(PREV), '本張須排在 #2731 那張之後')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const c = code(mig)
  assert.doesNotMatch(c, /drop |truncate|delete from|primary key|grant [^;]*to (anon|authenticated|public)/i, '不刪、不清、不改主鍵、不開放給匿名與登入角色')
  assert.deepEqual([...c.matchAll(/add column if not exists (\w+) (\w+)/g)].map(m => `${m[1]} ${m[2]}`), ['usage_compact_limit smallint'])
  assert.doesNotMatch(c, /add column[^;]*(not null|default)/i, '新欄位可空、沒有預設值（既有的列不轉換、不改寫）')
  assert.match(c, /alter table relay\.partner_sessions\s+add column/i, '欄位加在對話（relay.partner_sessions）上，與其他 usage_ 欄位同處')
  assert.deepEqual([...c.matchAll(/\bupdate relay\.\w+/gi)].map(m => m[0]), ['update relay.partner_sessions', 'update relay.partners'], '只有 #2731 原本就有的兩個 UPDATE（寫用量、降起算點）；沒有搬資料的 UPDATE')
  assert.deepEqual([...c.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), [PUT, JSON_FN], '只重寫這兩支函式')
  assert.doesNotMatch(c, /asn_relay_list|asn_relay_partner_sync|asn_relay_partner_succeed|asn_relay_partner_usage_since\(|create trigger|drop trigger/i, '名單、同步、接班、起算函式與觸發器本張不動')
  for (const fn of [PUT, JSON_FN]) assert.match(body(mig, fn), /security definer\s+set search_path to ''/i, fn)
  assert.match(c, /revoke all on function public\.asn_relay_partner_usage_put\(text, jsonb\) from public, anon, authenticated;\s+grant execute on function public\.asn_relay_partner_usage_put\(text, jsonb\) to service_role;/i)
  assert.match(c, /revoke all on function relay\.partner_usage_json\(text\) from public, anon, authenticated;/i)
  assert.doesNotMatch(c, /grant execute on function relay\.partner_usage_json/i, '用量物件函式不開放給任何角色')
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261205190000_usage_compact_limit_down\.sql/m)
  assert.match(mig, /部署順序：先本 migration（資料庫）、再 Edge relay、最後電腦端/, '部署順序寫在檔頭')
})

test('靜態：用量寫入函式與 #2731 那一版只差 compact_limit 相關四處（宣告、算值、寫入、有變才更新的判斷）；用量物件只多一個 compact_limit；其餘逐字相同', () => {
  const prevPut = squash(body(read(PREV), PUT))
  const nowPut = squash(body(mig, PUT))
  // 算值那一段整段寫死：型別擋在轉型之前、整數、2～10（與設定頁、Edge 同一個範圍）、smallint
  const assign = ` v_climit := case when coalesce(jsonb_typeof(m->'compact_limit'), '') = 'number' then case when (m->>'compact_limit')::numeric = floor((m->>'compact_limit')::numeric) and (m->>'compact_limit')::numeric between 2 and 10 then (m->>'compact_limit')::numeric::smallint end end;`
  let back = nowPut
  back = dropOnce(back, ' v_climit smallint;')
  back = dropOnce(back, assign)
  back = dropOnce(back, ' usage_compact_limit = v_climit,')
  back = dropOnce(back, ' or s.usage_compact_limit is distinct from v_climit')
  assert.equal(back, prevPut, '拿掉 compact_limit 的四處之後與 #2731 那一版逐字相同（包含「起算點只降不升」那一段）')
  // 「有變才更新」把它算進去：寫入的值與判斷用的是同一個變數
  assert.match(nowPut, /usage_compact = v_compact, usage_compact_limit = v_climit, usage_node = p_node,/)
  assert.match(nowPut, /or s\.usage_compact is distinct from v_compact or s\.usage_compact_limit is distinct from v_climit\);/)
  assert.doesNotMatch(nowPut, /bad_compact_limit|bad_climit/, '不新增丟列的原因代碼：壞的 compact_limit 只當空值')
  const prevJson = squash(body(read(PREV), JSON_FN))
  const nowJson = squash(body(mig, JSON_FN))
  assert.equal(dropOnce(nowJson, ", 'compact_limit', c.usage_compact_limit"), prevJson, '拿掉 compact_limit 之後與 #2731 逐字相同（first_at、since_at、since_total、usage_pruned 的算法都在裡面）')
  assert.match(nowJson, /'since_total', case when p\.usage_since_at is null then null else greatest\(0, .*? end, 'compact_limit', c\.usage_compact_limit\) from relay\.partner_sessions c/, '只在最後多帶一個，取目前那段對話（c）的欄位；一律出現（沒有值就是 null，不是缺欄位）')
  assert.match(nowJson, /'total', c\.usage_new \+ c\.usage_out \+ b\.v,/, '名單上的「全部」逐字不變')
})

test('靜態：回復檔把兩支函式逐字換回 #2731 的原文（權限一併原樣）、再刪新欄位；不碰 #2731 的觸發器、欄位與起算函式', () => {
  for (const fn of [PUT, JSON_FN]) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${fn}(`))
    assert.equal(defines.at(-1), PREV, `${fn} 本張之前最後一次定義`)
    assert.equal(verbatim(body(down, fn)), verbatim(body(read(PREV), fn)), `${fn} 回復檔逐字＝#2731 那一版`)
    assert.notEqual(squash(body(mig, fn)), squash(body(down, fn)), '本張真的改了函式')
  }
  const prevCode = code(read(PREV))
  const downCode = code(down)
  for (const line of [
    'revoke all on function public.asn_relay_partner_usage_put(text, jsonb) from public, anon, authenticated;',
    'grant execute on function public.asn_relay_partner_usage_put(text, jsonb) to service_role;',
    'revoke all on function relay.partner_usage_json(text) from public, anon, authenticated;',
  ]) assert.ok(prevCode.includes(line) && downCode.includes(line), line)
  assert.deepEqual([...downCode.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), [PUT, JSON_FN], '只換回這兩支')
  assert.deepEqual([...downCode.matchAll(/drop column (?:if exists )?(\w+)/gi)].map(m => m[1]), ['usage_compact_limit'], '只刪本張加的那一欄')
  assert.match(downCode, /alter table relay\.partner_sessions\s+drop column if exists usage_compact_limit;/i)
  const at = re => downCode.search(re)
  assert.ok(at(/create or replace function public\.asn_relay_partner_usage_put/i) >= 0
    && at(/create or replace function public\.asn_relay_partner_usage_put/i) < at(/create or replace function relay\.partner_usage_json/i)
    && at(/create or replace function relay\.partner_usage_json/i) < at(/alter table relay\.partner_sessions\s+drop column/i),
  '順序：先換函式、最後才刪欄位')
  const outside = downCode.replace(/\$function\$[\s\S]*?\$function\$/g, '') // 函式本體以外（本體是 #2731 原文，裡面本來就有 update、usage_pruned）
  assert.doesNotMatch(outside, /usage_pruned|usage_since|trigger|asn_relay_list|drop table|drop function|truncate|delete from|update |insert into|grant [^;]*to (anon|authenticated|public)/i, '回復檔函式本體以外只有權限敘述與刪欄位')
  assert.doesNotMatch(downCode.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /alter table relay\.partners\b/i, '不碰夥伴表（#2731 的三個欄位留著）')
})

// ---------------- 實跑 ----------------
const boot = () => bootBase(f => f <= F)
const put = (db, rowsIn, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(rowsIn)])
const putRaw = (db, text, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, text])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const since = db => one(db, `public.asn_relay_partner_usage_since($1, $2, $3, $4)`, [PC, U1, PC, P(1)])
const roster = (db, names, node = PC) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(names.map(name => ({ name, status: 'idle', engine: 'claude' })))])
const agentOf = async (db, pid, node = PC) => {
  const m = (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(x => x.id === node)
  return [...m.agents, ...m.offline_agents].find(a => a.partner_id === pid)
}
const sessionRow = async (db, sid) => (await rows(db, `select usage_compact_limit l, usage_seen_at::text seen, usage_new n, xmin::text x from relay.partner_sessions where session_id = $1`, [sid]))[0]
const partnerRow = async (db, pid) => (await rows(db, `select usage_since_base base, usage_pruned pruned, xmin::text x from relay.partners where partner_id = $1`, [pid]))[0]
const oldSession = (db, pid, session) =>
  db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at) values ($1, $2, now() - interval '1 day')`, [pid, session])
async function withPartner(db) {
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1) }])
  await sync(db, [{ name: '乙', session_id: S(9), partner_id: P(9) }], PC2)
}
const USAGE_KEYS = ['age_s', 'before', 'cache_read', 'compact', 'device', 'first_at', 'here', 'since_at', 'since_total', 'sub', 'total'] // #2731 之後的十一個欄位

test('實跑：舊電腦端不送 compact_limit——名單 usage 的 compact_limit 一律出現且是 null，其餘十一個欄位與數字照舊；沒有用量的夥伴沒有 usage 鍵', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await roster(db, ['甲'])
  const r = await put(db, [u(S(1))])
  assert.equal(r.written, 1); assert.equal('dropped' in r, false)
  const a = await agentOf(db, P(1))
  assert.deepEqual(Object.keys(a.usage).sort(), [...USAGE_KEYS, 'compact_limit'].sort())
  assert.ok('compact_limit' in a.usage, '鍵存在（不是缺欄位）')
  assert.equal(a.usage.compact_limit, null)
  assert.equal(a.usage.total, 1200); assert.equal(a.usage.here, 1200); assert.equal(a.usage.compact, 2)
  assert.equal((await sessionRow(db, S(1))).l, null, '資料庫存的是空值')
  assert.equal('usage' in (await agentOf(db, P(9), PC2)), false)
})

test('實跑：新電腦端送 N——帶出 N（數字型別）；邊界 2 與 10；在線列、名單來源的離線列、補的已關夥伴三種列都有', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }, { name: '丁', session_id: S(4), partner_id: P(4) }])
  await roster(db, ['甲', '丙']) // 丁不在名單：只靠夥伴資料補成離線列
  const r = await put(db, [u(S(1), { compact_limit: 3 }), u(S(3), { compact_limit: 2 }), u(S(4), { compact_limit: 10 })])
  assert.equal(r.written, 3); assert.equal('dropped' in r, false)
  const on = await agentOf(db, P(1))
  assert.equal(on.online, true); assert.equal(on.usage.compact_limit, 3); assert.equal(typeof on.usage.compact_limit, 'number')
  await db.query(`update relay.roster set seen_at = now() - interval '2 days' where node = $1 and partner_id = $2`, [PC, P(3)])
  const off = await agentOf(db, P(3))
  assert.equal(off.online, false); assert.equal(off.usage.compact_limit, 2, '最小值 2')
  const filled = await agentOf(db, P(4))
  assert.equal(filled.online, false); assert.equal(filled.usage.compact_limit, 10, '最大值 10')
  assert.equal(on.usage.total, 1200, '用量數字沒被影響')
})

test('實跑（必驗）：只有 N 變、其他數字完全相同——仍然寫入並帶出新值；N 不變、其他也不變——不寫（一樣的一列再送是 no-op）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  assert.equal((await put(db, [u(S(1), { compact_limit: 3 })])).written, 1)
  const x0 = await sessionRow(db, S(1))
  assert.equal(x0.l, 3)
  // 一樣的一列再送：不寫（也證明下面的寫入不是用量節流的 10 分鐘造成的：usage_seen_at 還很新）
  const same = await put(db, [u(S(1), { compact_limit: 3 })])
  assert.deepEqual([same.written, same.unchanged], [0, 1])
  assert.deepEqual(await sessionRow(db, S(1)), x0, '那一列沒被改寫（xmin、usage_seen_at 都不動）')
  // 只有 N 變：其他六個數字一個字都沒動
  const changed = await put(db, [u(S(1), { compact_limit: 5 })])
  assert.deepEqual([changed.written, changed.unchanged], [1, 0], '只有 N 變也要寫入')
  const x1 = await sessionRow(db, S(1))
  assert.equal(x1.l, 5); assert.notEqual(x1.x, x0.x, '那一列真的被寫了')
  const a = await agentOf(db, P(1))
  assert.equal(a.usage.compact_limit, 5, '名單立刻帶出新值')
  assert.deepEqual([a.usage.here, a.usage.total, a.usage.cache_read, a.usage.sub, a.usage.compact], [1200, 1200, 5000, 300, 2], '其他數字沒動')
  const again = await put(db, [u(S(1), { compact_limit: 5 })])
  assert.deepEqual([again.written, again.unchanged], [0, 1])
  assert.deepEqual(await sessionRow(db, S(1)), x1)
  // 連續改 N：每一次都寫，從大到小到邊界都帶得出
  for (const n of [7, 2, 10, 4]) {
    const r = await put(db, [u(S(1), { compact_limit: n })])
    assert.deepEqual([r.written, r.unchanged], [1, 0], `N → ${n}`)
    assert.equal((await agentOf(db, P(1))).usage.compact_limit, n)
  }
  // 其他數字變、N 沒變：照寫，N 不被洗掉
  assert.equal((await put(db, [u(S(1), { new_tokens: 1100, compact_limit: 4 })])).written, 1)
  const b = await agentOf(db, P(1))
  assert.deepEqual([b.usage.compact_limit, b.usage.total], [4, 1300])
})

test('實跑：N 不合格式（0、1、11 以上、負數、字串、小數、布林、null、物件、陣列）＝當空值；那一列的其他用量照收、不丟列、不報 dropped；壞值不造成每一輪都重寫', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  const bad = [0, 1, 11, 12, 100, 1000, 1e12, -1, -3, '5', '', 'abc', 2.5, 5.5, 9.99, 1.99, 10.01, true, false, null, {}, [], [5], { n: 5 }]
  let i = 0
  for (const v of bad) {
    i += 1
    const tag = JSON.stringify(v)
    // A：先存一個合格的 N（其他數字固定）
    await put(db, [u(S(1), { new_tokens: 1000, compact_limit: 4 })])
    assert.equal((await sessionRow(db, S(1))).l, 4, `${tag}：先存了 4`)
    // B：其他數字一個字都沒動，只有 N 變成不合格 → 變回空值並更新（不是被忽略、也不是留著舊的 4）
    const r = await put(db, [u(S(1), { new_tokens: 1000, compact_limit: v })])
    assert.deepEqual([r.written, r.unchanged], [1, 0], `${tag}：N 從 4 變空值要寫入`)
    assert.equal('dropped' in r, false, `${tag}：不丟列`)
    assert.equal((await sessionRow(db, S(1))).l, null, `${tag}：當空值`)
    assert.equal((await agentOf(db, P(1))).usage.compact_limit, null)
    // C：同樣的壞值再送一次＝沒變，不寫（不會每一輪都改寫那一列）
    const again = await put(db, [u(S(1), { new_tokens: 1000, compact_limit: v })])
    assert.deepEqual([again.written, again.unchanged], [0, 1], `${tag}：再送一次不寫`)
    // D：其他數字有變、N 壞：照收（壞的 N 不拖垮那一列）
    const d = await put(db, [u(S(1), { new_tokens: 2000 + i, compact_limit: v })])
    assert.equal(d.written, 1); assert.equal('dropped' in d, false)
    const a = (await agentOf(db, P(1))).usage
    assert.equal(a.here, 2000 + i + 200, `${tag}：其他用量照收`)
    assert.equal(a.compact_limit, null)
  }
  // 以 JSON 原文送：5.0 與 1e1 是整數（5、10）；2.0000001、1.0 不合格
  const raw = extra => `[${JSON.stringify(u(S(1))).replace(/\}$/, `,${extra}}`)}]`
  for (const [lit, want] of [['5.0', 5], ['1e1', 10], ['2.0', 2], ['1.0', null], ['2.0000001', null], ['10.5', null], ['1e2', null], ['-5.0', null]]) {
    await putRaw(db, raw('"compact_limit":4'))
    await putRaw(db, raw(`"compact_limit":${lit}`))
    assert.equal((await agentOf(db, P(1))).usage.compact_limit, want, lit)
  }
})

test('實跑：之前有 N、這次不帶（沒開自動交接）——變回空值並更新（其他數字都相同也一樣）；再不帶就不寫', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1), { compact_limit: 6 })])
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 6)
  const r = await put(db, [u(S(1))])
  assert.deepEqual([r.written, r.unchanged], [1, 0])
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, null)
  assert.equal((await sessionRow(db, S(1))).l, null)
  const again = await put(db, [u(S(1))])
  assert.deepEqual([again.written, again.unchanged], [0, 1])
  // 明寫 null 與不帶一樣
  await put(db, [u(S(1), { compact_limit: 8 })])
  assert.equal((await put(db, [u(S(1), { compact_limit: null })])).written, 1)
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, null)
})

test('實跑：名單只帶「目前那段對話」的 N（舊對話的不外漏）；換視窗後新視窗自己的 N；同一次送兩列只有一列 N 變＝寫一列、不變一列', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8), { compact_limit: 7 }), u(S(1), { compact_limit: 3 })])
  const a = (await agentOf(db, P(1))).usage
  assert.equal(a.compact_limit, 3); assert.equal(a.total, 2400, '全部＝兩段合計，照舊')
  await put(db, [u(S(1))]) // 目前這段沒開自動交接：不能拿舊對話的 7 湊
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, null)
  assert.equal((await sessionRow(db, S(8))).l, 7, '舊對話那一列不動')
  // 換視窗：新視窗還沒有用量時名單不帶 usage；有了之後帶它自己的 N
  await sync(db, [{ name: '甲', session_id: S(2), partner_id: P(1) }])
  assert.equal('usage' in (await agentOf(db, P(1))), false)
  await put(db, [u(S(2), { compact_limit: 9 })])
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 9)
  // 兩位夥伴同一次送
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }])
  assert.equal((await put(db, [u(S(2), { compact_limit: 9 }), u(S(3), { compact_limit: 4 })])).written, 1, '丙是第一次寫入、甲沒變')
  const r = await put(db, [u(S(2), { compact_limit: 9 }), u(S(3), { compact_limit: 5 })])
  assert.deepEqual([r.written, r.unchanged], [1, 1], '丙只有 N 變＝寫；甲都沒變＝不寫')
  assert.deepEqual([(await agentOf(db, P(1))).usage.compact_limit, (await agentOf(db, P(3))).usage.compact_limit], [9, 5])
  // 別台電腦送的列不能寫進這台的夥伴（原有的歸屬檢查沒被弄壞）
  const other = await put(db, [u(S(2), { compact_limit: 2 })], PC2)
  assert.deepEqual([other.written, other.unchanged, other.dropped], [0, 0, 1])
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 9)
})

test('實跑：#2731 沒被弄壞——N 單獨變動不碰起算點、不改夥伴那一列、不改起算後的量；往下校準照舊降起算點、修剪補回照舊', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1), { compact_limit: 3 })])
  assert.equal((await since(db)).ok, true)
  assert.equal(Number((await partnerRow(db, P(1))).base), 2400)
  await put(db, [u(S(1), { new_tokens: 1500, compact_limit: 3 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 500)
  const p0 = await partnerRow(db, P(1))
  // 只有 N 變：寫入了，但夥伴那一列沒被碰（沒有降起算點的 UPDATE）、起算後的量不變
  const r = await put(db, [u(S(1), { new_tokens: 1500, compact_limit: 6 })])
  assert.deepEqual([r.written, r.unchanged], [1, 0])
  const a = (await agentOf(db, P(1))).usage
  assert.deepEqual([a.compact_limit, a.since_total, a.total], [6, 500, 2900])
  assert.deepEqual(await partnerRow(db, P(1)), p0, '夥伴那一列沒動（xmin 一樣）')
  // 同一段對話的用量被往下校準（帶著 N 一起送）：起算點降到「全部加 usage_pruned」、起算後的量不為負
  await put(db, [u(S(1), { new_tokens: 500, compact_limit: 6 })])
  assert.equal(Number((await partnerRow(db, P(1))).base), 1900, '2400 → 700 加 S(8) 的 1200')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 0)
  await put(db, [u(S(1), { new_tokens: 530, compact_limit: 6 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 30)
  // 修剪補回
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)])
  assert.equal(Number((await partnerRow(db, P(1))).pruned), 1200)
  const g = (await agentOf(db, P(1))).usage
  assert.deepEqual([g.since_total, g.total, g.compact_limit], [30, 730, 6], '修剪不影響起算後的量，也不影響 N')
})

test('實跑：兩支函式的屬性與權限與 #2731 那一版逐項相同（security definer、空 search_path、stable、只給 service_role、匿名與登入角色不能執行）', { skip }, async () => {
  const [db, prev] = [await boot(), await bootBase(f => f <= PREV)]
  const attrs = d => rows(d, `select proname, prosecdef, provolatile, proretset, pg_get_function_result(oid) res, pg_get_function_arguments(oid) args, proconfig::text cfg, proacl::text acl
    from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json') order by proname`)
  const now = await attrs(db)
  assert.equal(now.length, 2)
  assert.deepEqual(now, await attrs(prev))
  assert.ok(now.every(a => a.prosecdef === true && a.cfg.includes('search_path')))
  for (const sig of ['public.asn_relay_partner_usage_put(text, jsonb)', 'relay.partner_usage_json(text)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await rows(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, sig]))[0].ok, false, `${role} ${sig}`)
    }
  }
  assert.equal((await rows(db, `select has_function_privilege('service_role', 'public.asn_relay_partner_usage_put(text, jsonb)', 'execute') ok`))[0].ok, true)
})

test('實跑：升級——套本張前已存的用量不轉換、不改寫（新欄位是空的，名單的 compact_limit 是 null）；本張可重跑、已存的 N 不變、沒有多出同名函式與欄位', { skip }, async () => {
  const db = await bootBase(f => f < F)
  await withPartner(db)
  await roster(db, ['甲'])
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1))])
  const snap = () => rows(db, `select session_id, usage_new, usage_out, usage_cache_read, usage_sub, usage_compact, usage_node, usage_at::text at, usage_seen_at::text seen, xmin::text x
    from relay.partner_sessions order by session_id`)
  const before = await snap()
  const listBefore = (await agentOf(db, P(1))).usage
  assert.equal('compact_limit' in listBefore, false, '套用前名單沒有這個鍵')
  await db.exec(mig)
  assert.deepEqual(await snap(), before, '套用本張：每一列的用量與 xmin 都不變（沒有轉換、沒有改寫）')
  const col = await rows(db, `select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'relay' and table_name = 'partner_sessions' and column_name = 'usage_compact_limit'`)
  assert.deepEqual(col, [{ data_type: 'smallint', is_nullable: 'YES', column_default: null }])
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_sessions where usage_compact_limit is not null`))[0].c, 0, '既有的列都是空')
  const { age_s: _a, ...b } = listBefore
  const { age_s: _b, ...a } = (await agentOf(db, P(1))).usage
  assert.deepEqual(a, { ...b, compact_limit: null }, '名單只多一個 compact_limit: null')
  // 可重跑
  await put(db, [u(S(1), { compact_limit: 4 })])
  await db.exec(mig)
  await db.exec(mig)
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 4, '重跑不動已存的 N')
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json')`))[0].c, 2, '沒有多出同名函式')
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partner_sessions' and column_name = 'usage_compact_limit'`))[0].c, 1)
})

test('實跑：回復檔——兩支函式回到 #2731 的原文（函式本體、屬性、權限與套用前相同）、新欄位消失、#2731 的欄位與觸發器還在、用量與名單照常、之後 usage_put 照常運作；再套一次本張回來', { skip }, async () => {
  const [db, prev] = [await boot(), await bootBase(f => f < F)]
  await withPartner(db)
  await roster(db, ['甲'])
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1), { compact_limit: 5 })])
  assert.equal((await since(db)).ok, true)
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 5)
  await db.exec(down)
  await db.exec(down) // 回復檔可重跑
  const a = await agentOf(db, P(1))
  assert.deepEqual(Object.keys(a.usage).sort(), USAGE_KEYS, '名單的 usage 回到 #2731 那十一個欄位（沒有 compact_limit）')
  assert.deepEqual([a.usage.total, a.usage.since_total], [2400, 0], '用量與 #2731 的起算照常')
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partner_sessions' and column_name = 'usage_compact_limit'`))[0].c, 0, '新欄位刪掉了')
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name in ('usage_since_at', 'usage_since_base', 'usage_pruned')`))[0].c, 3, '#2731 的三個欄位還在')
  assert.equal((await rows(db, `select count(*)::int c from pg_trigger where tgname = 'partner_sessions_add_usage_pruned'`))[0].c, 1, '#2731 的修剪補回觸發器還在')
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = 'asn_relay_partner_usage_since'`))[0].c, 1, '#2731 的起算函式還在')
  const src = d => rows(d, `select proname, prosrc, prosecdef, provolatile, proconfig::text cfg, proacl::text acl from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json') order by proname`)
  assert.deepEqual(await src(db), await src(prev), '兩支函式本體、屬性與權限與套用前逐字相同')
  assert.equal(Number((await rows(db, `select usage_new from relay.partner_sessions where session_id = $1`, [S(1)]))[0].usage_new), 1000, '已存的用量保留')
  // 回復之後電腦端若仍送 compact_limit：被忽略、不出錯、不丟列；只有 N 變就不寫（回到 #2731 的行為）
  const w = await put(db, [u(S(1), { new_tokens: 2000, compact_limit: 5 })])
  assert.deepEqual([w.written, 'dropped' in w], [1, false])
  const ignored = await put(db, [u(S(1), { new_tokens: 2000, compact_limit: 9 })])
  assert.deepEqual([ignored.written, ignored.unchanged], [0, 1])
  assert.equal((await agentOf(db, P(1))).usage.total, 3400, '目前這段 2200 加舊對話 1200')
  // 再套一次本張：欄位回來、已存的 N 沒了（回復時一起刪）、usage_put 與名單照常
  await db.exec(mig)
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, null)
  assert.equal((await put(db, [u(S(1), { new_tokens: 2000, compact_limit: 9 })])).written, 1)
  assert.equal((await agentOf(db, P(1))).usage.compact_limit, 9)
})
