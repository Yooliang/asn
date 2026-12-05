// #2708 用量列的後台：20261205100000_usage_on_partner_sessions.sql
// 靜態：只加欄位、兩支新函式、名單函式只多一個 usage；回復檔逐字＝上一版。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, PC2, OTHER, P, S, T1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261205100000_usage_on_partner_sessions.sql'
const PREV_MIG = '20261204120000_roster_declared_partner_id.sql'
const PREV_LIST = '20261204120000_roster_declared_partner_id.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase()
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}

test('靜態：版本號不撞；只加可空欄位、不刪不轉；新函式權限與屬性照既有同類函式', () => {
  assert.equal(files.filter(f => f.startsWith('20261205100000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf(PREV_MIG), '本張須排在上一張 migration 之後')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const c = code(mig)
  assert.doesNotMatch(c, /drop |truncate|delete from|primary key|grant [^;]*to (anon|authenticated|public)/i)
  const adds = [...c.matchAll(/add column if not exists (\w+) (\w+)/g)].map(m => `${m[1]} ${m[2]}`)
  assert.deepEqual(adds, ['usage_new bigint', 'usage_out bigint', 'usage_cache_read bigint', 'usage_sub bigint', 'usage_compact integer', 'usage_node text', 'usage_at timestamptz', 'usage_seen_at timestamptz'])
  assert.doesNotMatch(c, /add column[^,;]*not null/i, '新欄位全部可空')
  // 新函式：security definer、空 search_path、只給 service_role（與 asn_relay_read_sync 相同）
  const put = body(mig, 'public.asn_relay_partner_usage_put')
  assert.match(put, /security definer\s+set search_path to ''/i)
  assert.match(c, /revoke all on function public\.asn_relay_partner_usage_put\(text, jsonb\) from public, anon, authenticated;\s+grant execute on function public\.asn_relay_partner_usage_put\(text, jsonb\) to service_role;/i)
  assert.match(c, /revoke all on function relay\.partner_usage_json\(text\) from public, anon, authenticated;/i)
  assert.match(body(mig, 'relay.partner_usage_json'), /security definer\s+set search_path to ''/i)
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261205100000_usage_on_partner_sessions_down\.sql/m)
})

test('靜態：名單函式與上一版只差 usage 那兩處；回復檔的名單函式逐字＝上一版、並刪掉兩支新函式', () => {
  const prev = squash(body(read(PREV_LIST), 'public.asn_relay_list'))
  assert.equal(squash(body(down, 'public.asn_relay_list')), prev)
  const now = squash(body(mig, 'public.asn_relay_list'))
  const back = now
    .replaceAll('left join lateral (select relay.partner_usage_json(pt.partner_id) as j) us on true ', '')
    .replaceAll("|| case when us.j is null then '{}'::jsonb else jsonb_build_object('usage', us.j) end ", '')
  assert.equal(back, prev)
  assert.equal(now.split("jsonb_build_object('usage', us.j)").length - 1, 2, '在線與離線兩處都帶')
  assert.match(code(down), /drop function if exists relay\.partner_usage_json\(text\);/i)
  assert.match(code(down), /drop function if exists public\.asn_relay_partner_usage_put\(text, jsonb\);/i)
  // 回復檔不刪欄位
  assert.doesNotMatch(code(down), /drop column|drop table/i)
})

const boot = () => bootBase(f => f <= F)
const put = (db, rowsIn, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(rowsIn)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const stored = (db, sess) => rows(db, `select * from relay.partner_sessions where session_id = $1`, [sess])
const roster = (db, names, node = PC) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(names.map(name => ({ name, status: 'idle', engine: 'claude' })))])
const agentOf = async (db, pid, node = PC) => {
  const m = (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(x => x.id === node)
  return [...m.agents, ...m.offline_agents].find(a => a.partner_id === pid)
}
async function withPartner(db) {
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1) }])
  await sync(db, [{ name: '乙', session_id: S(9), partner_id: P(9) }], PC2)
}

test('實跑：寫進自己節點夥伴的那段對話；換算時間點用後台自己的時鐘；舊的沒帶用量的列都是空', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  const r = await put(db, [u(S(1), { age_s: 90 })])
  assert.deepEqual(r, { ok: true, written: 1, unchanged: 0 })
  const [row] = await stored(db, S(1))
  assert.equal(Number(row.usage_new), 1000); assert.equal(Number(row.usage_out), 200)
  assert.equal(Number(row.usage_cache_read), 5000); assert.equal(Number(row.usage_sub), 300); assert.equal(row.usage_compact, 2)
  assert.equal(row.usage_node, PC)
  const gap = (await rows(db, `select extract(epoch from (usage_seen_at - usage_at)) g from relay.partner_sessions where session_id = $1`, [S(1)]))[0].g
  assert.ok(Math.abs(Number(gap) - 90) < 2, `時間點＝後台現在減 age_s（差 ${gap} 秒）`)
  const other = (await stored(db, S(9)))[0]
  assert.equal(other.usage_at, null, '沒回報的對話列不動')
})

test('實跑：只准寫自己節點的夥伴（別台的對話編號當壞列丟掉、原列不動）；不存在的對話也丟', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  const r = await put(db, [u(S(9)), u('sess-9999-zzzz'), u(S(1))], PC)
  assert.equal(r.written, 1)
  assert.equal(r.dropped, 2)
  assert.deepEqual(r.dropped_reasons, ['no_partner', 'no_partner'])
  assert.equal((await stored(db, S(9)))[0].usage_at, null, '別台的夥伴沒有被寫到')
  assert.deepEqual(await put(db, [u(S(1))], 'nobody'), { error: 'not_found' })
  assert.deepEqual(await put(db, [u(S(1))], OTHER), { ok: true, written: 0, unchanged: 0, dropped: 1, dropped_reasons: ['no_partner'] }, '別帳號的節點也寫不到這位')
})

test('實跑：整批先檢查（不是陣列、超過 100 列）；壞列只丟那一列、不丟例外，好列照寫', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  assert.deepEqual(await one(db, `public.asn_relay_partner_usage_put($1, '{}'::jsonb)`, [PC]), { error: 'bad_request' })
  assert.deepEqual(await one(db, `public.asn_relay_partner_usage_put($1, null::jsonb)`, [PC]), { error: 'bad_request' })
  assert.deepEqual(await put(db, Array.from({ length: 101 }, () => u(S(1)))), { error: 'bad_request' })
  assert.equal((await stored(db, S(1)))[0].usage_at, null, '被整批拒絕就一列都沒寫')
  const bad = [
    ['not_object', 5], ['not_object', null], ['bad_session', u('x')], ['bad_session', { ...u(S(1)), session_id: 7 }],
    ['bad_new', u(S(1), { new_tokens: -1 })], ['bad_new', u(S(1), { new_tokens: '5' })], ['bad_new', u(S(1), { new_tokens: 1e13 })],
    ['bad_output', u(S(1), { output_tokens: undefined })], ['bad_cache_read', u(S(1), { cache_read_tokens: null })], ['bad_sub', u(S(1), { sub_tokens: -5 })],
    ['bad_compact', u(S(1), { compact: undefined })], ['bad_compact', u(S(1), { compact: null })],
    ['bad_compact', u(S(1), { compact: 100001 })], ['bad_age', u(S(1), { age_s: -1 })], ['bad_age', u(S(1), { age_s: 604801 })],
  ]
  const r = await put(db, [...bad.map(b => b[1]), u(S(1), { new_tokens: 77 })])
  assert.equal(r.ok, true)
  assert.equal(r.written, 1)
  assert.equal(r.dropped, bad.length)
  assert.deepEqual(r.dropped_reasons, bad.map(b => b[0]))
  assert.equal(Number((await stored(db, S(1)))[0].usage_new), 77)
})

test('實跑：數字沒變且距上次寫入不到 10 分鐘就不寫；數字有變或超過 10 分鐘才寫（usage_seen_at 照規則更新）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  const t0 = (await stored(db, S(1)))[0]
  const same = await put(db, [u(S(1), { age_s: 500 })])
  assert.deepEqual(same, { ok: true, written: 0, unchanged: 1 })
  const t1 = (await stored(db, S(1)))[0]
  assert.equal(String(t1.usage_seen_at), String(t0.usage_seen_at), '沒變就沒寫')
  assert.equal(String(t1.usage_at), String(t0.usage_at))
  // 數字有變（任何一欄）就寫
  for (const [k, v] of [['new_tokens', 1001], ['output_tokens', 201], ['cache_read_tokens', 5001], ['sub_tokens', 301], ['compact', 3]]) {
    assert.equal((await put(db, [u(S(1), { [k]: v })])).written, 1, k)
    await put(db, [u(S(1))]) // 改回原值（也算有變）
  }
  // 超過 10 分鐘就算沒變也寫
  await put(db, [u(S(1))])
  await db.query(`update relay.partner_sessions set usage_seen_at = now() - interval '11 minutes' where session_id = $1`, [S(1)])
  assert.equal((await put(db, [u(S(1))])).written, 1)
  await db.query(`update relay.partner_sessions set usage_seen_at = now() - interval '9 minutes' where session_id = $1`, [S(1)])
  assert.equal((await put(db, [u(S(1))])).unchanged, 1, '9 分鐘內不寫')
})

test('實跑：剛好 10 分鐘還不寫（嚴格小於）；換了電腦回報就算數字沒變、也沒滿 10 分鐘也要寫並改記新電腦', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  // 同一個交易裡 now() 不動：把 usage_seen_at 設成剛好 10 分鐘前再呼叫，邊界才釘得住（9 分、11 分的測試釘不到 < 與 <=）
  await db.transaction(async tx => {
    await tx.query(`update relay.partner_sessions set usage_seen_at = now() - interval '10 minutes' where session_id = $1`, [S(1)])
    const r = await one(tx, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [PC, JSON.stringify([u(S(1))])])
    assert.deepEqual(r, { ok: true, written: 0, unchanged: 1 }, '剛好 10 分鐘不寫')
  })
  // 換電腦：數字相同、剛寫過，但原本記的是別台電腦 → 要寫、並改記這台
  await db.query(`update relay.partner_sessions set usage_node = $2, usage_seen_at = now() where session_id = $1`, [S(1), PC2])
  assert.deepEqual(await put(db, [u(S(1))]), { ok: true, written: 1, unchanged: 0 })
  assert.equal((await stored(db, S(1)))[0].usage_node, PC)
  assert.deepEqual(await put(db, [u(S(1))]), { ok: true, written: 0, unchanged: 1 }, '記對電腦後數字沒變就不寫')
})

test('實跑：名單每位夥伴多帶 usage（here、cache_read、sub、compact、before、age_s、device、total）；沒用量就不帶', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await roster(db, ['甲'])
  const before = await agentOf(db, P(1))
  assert.equal('usage' in before, false, '沒有用量就不帶這個鍵')
  assert.equal(before.partner_id, P(1))
  // 同一位換了對話：舊對話的用量算進 before
  await put(db, [u(S(1), { new_tokens: 4000, output_tokens: 1000 })])
  await sync(db, [{ name: '甲', session_id: S(2), partner_id: P(1) }])
  await put(db, [u(S(2), { new_tokens: 700, output_tokens: 300, cache_read_tokens: 9, sub_tokens: 4, compact: 1, age_s: 60 })])
  const a = await agentOf(db, P(1))
  assert.deepEqual(Object.keys(a.usage).sort(), ['age_s', 'before', 'cache_read', 'compact', 'device', 'here', 'sub', 'total'])
  assert.deepEqual({ ...a.usage, age_s: undefined }, { here: 1000, cache_read: 9, sub: 4, compact: 1, before: 5000, age_s: undefined, device: '工作機', total: 6000 })
  assert.ok(a.usage.age_s >= 60 && a.usage.age_s < 65, `age_s＝後台現在減 usage_at：${a.usage.age_s}`)
  // 其餘欄位與別的夥伴不受影響
  await roster(db, ['乙'], PC2)
  assert.equal('usage' in (await agentOf(db, P(9), PC2)), false)
  // 離線的夥伴也帶
  await db.query(`update relay.roster set seen_at = now() - interval '2 days' where node = $1`, [PC])
  const off = await agentOf(db, P(1))
  assert.equal(off.online, false)
  assert.equal(off.usage.here, 1000)
})

test('實跑：新函式不開放給匿名與登入角色；回復檔套下去後名單不再帶 usage、新函式消失、用量欄位與資料保留', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await roster(db, ['甲'])
  await put(db, [u(S(1))])
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await rows(db, `select has_function_privilege($1, 'public.asn_relay_partner_usage_put(text, jsonb)', 'execute') ok`, [role]))[0].ok, false, role)
  }
  assert.equal((await rows(db, `select has_function_privilege('service_role', 'public.asn_relay_partner_usage_put(text, jsonb)', 'execute') ok`))[0].ok, true)
  assert.ok((await agentOf(db, P(1))).usage)
  await db.exec(down)
  assert.equal('usage' in (await agentOf(db, P(1))), false)
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json')`))[0].c, 0)
  assert.equal(Number((await stored(db, S(1)))[0].usage_new), 1000, '回復不刪已存的用量')
})
