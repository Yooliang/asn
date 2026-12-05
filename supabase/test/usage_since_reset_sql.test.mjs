// #2731 用量列「重新起算」的後台：20261205163000_usage_since_reset.sql
// 靜態：只加三個可空欄位（起算時間、起算點、修剪補回量）、重寫兩支函式（用量寫入、用量物件）、新增一支函式、一個「刪對話時補回修剪量」的觸發器與它的函式；
//   回復檔把兩支函式逐字換回上一版、依序刪掉新函式、觸發器、觸發器函式與新欄位；名單函式不動。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止。修剪補回另外走真實的夥伴同步函式（換視窗時刪最舊的已結束對話、只留 50 筆）。
// 數字約定：測試裡每段對話都用 u() 的預設用量，新送出 1000 加輸出 200 ＝ 1200；「全部」＝各對話的新送出加輸出合計。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, PC2, OTHER, P, S, T1, U1, U2 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261205163000_usage_since_reset.sql'
const PREV = '20261205100000_usage_on_partner_sessions.sql' // 本張重寫的兩支函式，本張之前最後一次定義的檔
const PREV_MIG = '20261205140000_offline_partners_list.sql' // 本張要排在它之後（只比相對順序，不寫死「我是最新的」）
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
const PUT = 'public.asn_relay_partner_usage_put'
const JSON_FN = 'relay.partner_usage_json'
const SINCE = 'public.asn_relay_partner_usage_since'
const PRUNE_FN = 'relay.partner_session_add_usage_pruned'
const TRIGGER = 'partner_sessions_add_usage_pruned'

test('靜態：版本號不撞、排在上一張之後；只動兩支函式、一支新函式、一個觸發器與它的函式、三個可空欄位；權限與屬性照既有；名單函式不動', () => {
  assert.equal(files.filter(f => f.startsWith('20261205163000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf(PREV_MIG), '本張須排在上一張 migration 之後')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const c = code(mig)
  // 唯一的 drop 是「重跑時先拿掉自己的觸發器」（照 repo 慣例 drop trigger if exists ＋ create trigger）；其餘不准刪東西
  const dropTrigger = `drop trigger if exists ${TRIGGER} on relay.partner_sessions;`
  assert.equal(c.split(dropTrigger).length - 1, 1, '只有一句 drop：重跑時先拿掉自己的觸發器')
  assert.doesNotMatch(c.replace(dropTrigger, ''), /drop |truncate|delete from|primary key|grant [^;]*to (anon|authenticated|public)/i)
  const adds = [...c.matchAll(/add column if not exists (\w+) (\w+)/g)].map(m => `${m[1]} ${m[2]}`)
  assert.deepEqual(adds, ['usage_since_at timestamptz', 'usage_since_base bigint', 'usage_pruned bigint'])
  assert.doesNotMatch(c, /add column[^,;]*not null/i, '新欄位全部可空')
  assert.match(c, /alter table relay\.partners\s+add column/i, '欄位加在夥伴（relay.partners）上，不是對話或本機')
  assert.deepEqual([...c.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), [PRUNE_FN, PUT, JSON_FN, SINCE], '只動這四支函式（沒有重寫任何同步函式）')
  assert.doesNotMatch(c, /asn_relay_list|asn_relay_partner_sync|asn_relay_partner_succeed/, '名單函式與同步、接班函式本張不動')
  for (const fn of [PRUNE_FN, PUT, JSON_FN, SINCE]) assert.match(body(mig, fn), /security definer\s+set search_path to ''/i, fn)
  for (const sig of ['public.asn_relay_partner_usage_put(text, jsonb)', 'public.asn_relay_partner_usage_since(text, uuid, text, text)']) {
    const e = sig.replaceAll('.', '\\.').replaceAll('(', '\\(').replaceAll(')', '\\)')
    assert.match(c, new RegExp(`revoke all on function ${e} from public, anon, authenticated;\\s+grant execute on function ${e} to service_role;`, 'i'), sig)
  }
  assert.match(c, /revoke all on function relay\.partner_usage_json\(text\) from public, anon, authenticated;/i)
  assert.match(c, /revoke all on function relay\.partner_session_add_usage_pruned\(\) from public, anon, authenticated;/i, '觸發器函式不開放給任何角色')
  assert.doesNotMatch(c, /grant execute on function relay\.partner_session_add_usage_pruned/i)
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261205163000_usage_since_reset_down\.sql/m)
})

test('靜態：修剪補回觸發器——刪對話之前（BEFORE DELETE）、逐列、只動夥伴表那一列（主鍵）、有用量且有起算點才累加、不攔任何刪除', () => {
  const c = squash(mig)
  assert.match(c, new RegExp(`create trigger ${TRIGGER} before delete on relay\\.partner_sessions for each row execute function relay\\.partner_session_add_usage_pruned\\(\\);`), '刪對話之前、逐列')
  const fn = squash(body(mig, PRUNE_FN))
  assert.match(fn, /returns trigger/)
  assert.match(fn, /^create or replace function relay\.partner_session_add_usage_pruned\(\) returns trigger language plpgsql security definer set search_path to '' as \$function\$ begin if old\.usage_at is not null then update relay\.partners set usage_pruned = coalesce\(usage_pruned, 0\) \+ coalesce\(old\.usage_new, 0\) \+ coalesce\(old\.usage_out, 0\) where partner_id = old\.partner_id and usage_since_at is not null; end if; return old; end; \$function\$;$/,
    '只有一個 UPDATE：補回量＝新送出加輸出（與「全部」同一個算法）、沒有用量的對話不補、沒有起算點的夥伴 where 不符合（不寫）、用主鍵、最後 return old（不攔刪除）')
  assert.equal(fn.split('update ').length - 1, 1, '觸發器只有一個 UPDATE')
  assert.doesNotMatch(fn, /delete |insert |raise |exception|return null|return new/, '不刪不增、不丟錯、不攔刪除')
})

test('靜態：用量寫入函式與上一版只差「起算點只降不升」那一道（只在寫進去之後、用主鍵找、沒掉就不寫、比的是全部加 usage_pruned）；用量物件只多三個欄位', () => {
  const prevPut = squash(body(read(PREV), PUT))
  const nowPut = squash(body(mig, PUT))
  const lower = /update relay\.partners q set usage_since_base = t\.total \+ coalesce\(q\.usage_pruned, 0\) from \(.*?\) t where q\.partner_id = t\.partner_id and t\.total \+ coalesce\(q\.usage_pruned, 0\) < q\.usage_since_base; /
  assert.match(nowPut, lower, '降起算點的那一句：降到「全部加 usage_pruned」，條件在 UPDATE 的 where（沒掉就沒有符合的列，不會寫）')
  assert.equal(nowPut.replace(lower, ''), prevPut, '拿掉那一句之後與上一版逐字相同（只多這一句）')
  assert.equal(nowPut.split('update relay.partners').length - 1, 1, '只多一個 UPDATE，而且只動夥伴表')
  assert.ok(nowPut.indexOf('if v_n > 0 then') < nowPut.indexOf('update relay.partners q') && nowPut.indexOf('update relay.partners q') < nowPut.indexOf('elsif exists'), '只在這一列真的寫進去之後才做；沒變動的列不碰')
  assert.match(nowPut, /relay\.partner_usage_json\(x\.partner_id\) ->> 'total'/, '「全部」與名單用同一個算法，不另寫一套')
  assert.match(nowPut, /x\.usage_since_base is not null\) t/, '沒有起算點的夥伴子查詢就是空的（省算力用的等價條件）')
  const prevJson = squash(body(read(PREV), JSON_FN))
  const nowJson = squash(body(mig, JSON_FN))
  const back = nowJson
    .replace(", 'first_at', f.v, 'since_at', p.usage_since_at, 'since_total', case when p.usage_since_at is null then null else greatest(0, c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0) - coalesce(p.usage_since_base, 0)) end)", ')')
    .replace(' cross join lateral (select min(x.started_at) as v from relay.partner_sessions x where x.partner_id = c.partner_id and x.usage_at is not null) f', '')
  assert.equal(back, prevJson, '拿掉三個新欄位之後與上一版逐字相同（原有八個欄位照舊，total 不變）')
  assert.match(nowJson, /greatest\(0, /, '起算後的量永遠不小於 0')
  assert.match(nowJson, /'total', c\.usage_new \+ c\.usage_out \+ b\.v,/, '名單上的「全部」逐字不變，不含 usage_pruned')
  const since = squash(body(mig, SINCE))
  assert.match(since, /update relay\.partners set usage_since_at = v_at, usage_since_base = v_total, usage_pruned = 0 where partner_id = p_partner_id;/, '再按一次起算：修剪補回量歸 0')
  // 競態：按下去（算「全部」再把 usage_pruned 歸 0）與修剪（刪對話的觸發器累加 usage_pruned）不能交錯，否則修剪的量被洗成 0。
  // pglite 單連線量不到競態，只能鎖文字：範圍限定在按下去函式的本體（body 切出來的；squash 已去掉註解，所以註解裡提到 for update 不算）
  assert.match(since, /perform 1 from relay\.partners p where p\.partner_id = p_partner_id and p\.node = p_node and p\.tenant_id is not distinct from v_t for update;/, '驗證夥伴存在的那一句要帶 for update（READ COMMITTED 下，後面算「全部」的查詢在拿到列鎖之後才取新的快照）')
  assert.equal(since.split('for update').length - 1, 1, '函式本體只有這一個 for update（只鎖這一列）')
  assert.ok(since.indexOf('for update') < since.indexOf('relay.partner_usage_json(') && since.indexOf('relay.partner_usage_json(') < since.indexOf('update relay.partners set usage_since_at'), '順序：先鎖夥伴那一列、再算「全部」、最後才寫起算點')
})

test('靜態：回復檔把兩支函式逐字換回上一版（權限一併原樣）、依序刪掉新函式、觸發器、觸發器函式與三個新欄位，不碰別的', () => {
  for (const fn of [PUT, JSON_FN]) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${fn}(`))
    assert.equal(defines.at(-1), PREV, `${fn} 本張之前最後一次定義`)
    assert.equal(verbatim(body(down, fn)), verbatim(body(read(PREV), fn)), `${fn} 回復檔逐字＝上一版`)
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
  assert.match(downCode, /drop function if exists public\.asn_relay_partner_usage_since\(text, uuid, text, text\);/i)
  assert.match(downCode, /drop trigger if exists partner_sessions_add_usage_pruned on relay\.partner_sessions;/i)
  assert.match(downCode, /drop function if exists relay\.partner_session_add_usage_pruned\(\);/i)
  assert.match(downCode, /alter table relay\.partners\s+drop column if exists usage_since_at,\s+drop column if exists usage_since_base,\s+drop column if exists usage_pruned;/i)
  const at = re => downCode.search(re)
  assert.ok(at(/drop trigger if exists partner_sessions_add_usage_pruned/i) >= 0
    && at(/drop trigger if exists partner_sessions_add_usage_pruned/i) < at(/drop function if exists relay\.partner_session_add_usage_pruned/i)
    && at(/drop function if exists relay\.partner_session_add_usage_pruned/i) < at(/alter table relay\.partners\s+drop column/i),
  '順序：先刪觸發器、再刪觸發器函式、最後才刪欄位（函式還被觸發器用著刪不掉）')
  const outside = downCode.replace(/\$function\$[\s\S]*?\$function\$/g, '') // 函式本體以外（本體是上一版原文，裡面本來就有 update）
  assert.doesNotMatch(outside, /asn_relay_list|drop table|truncate|delete from|update |insert into|grant [^;]*to (anon|authenticated|public)/i)
  assert.doesNotMatch(downCode, /asn_relay_list/)
  assert.doesNotMatch(downCode, /drop column[^;]*usage_(new|out|cache_read|sub|compact|node|at|seen_at)\b/i, '只刪本張加的兩欄，不刪 #2708 的用量欄位')
})

const boot = () => bootBase(f => f <= F)
const put = (db, rowsIn, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(rowsIn)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const since = (db, o = {}) => one(db, `public.asn_relay_partner_usage_since($1, $2, $3, $4)`,
  [o.actor === undefined ? PC : o.actor, o.user === undefined ? U1 : o.user, o.node === undefined ? PC : o.node, o.pid === undefined ? P(1) : o.pid]) // null 就是 null（測「沒帶」），只有沒寫才用預設
const roster = (db, names, node = PC) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(names.map(name => ({ name, status: 'idle', engine: 'claude' })))])
const agentOf = async (db, pid, node = PC) => {
  const m = (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(x => x.id === node)
  return [...m.agents, ...m.offline_agents].find(a => a.partner_id === pid)
}
const partnerRow = async (db, pid) => (await rows(db, `select usage_since_at, usage_since_base, usage_pruned from relay.partners where partner_id = $1`, [pid]))[0]
const baseOf = async (db, pid) => { const r = await partnerRow(db, pid); return r.usage_since_base == null ? null : Number(r.usage_since_base) }
const xminOf = async (db, pid) => (await rows(db, `select xmin::text x from relay.partners where partner_id = $1`, [pid]))[0].x
const oldSession = (db, pid, session, startedAt = null) =>
  db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at) values ($1, $2, coalesce($3::timestamptz, now() - interval '1 day'))`, [pid, session, startedAt])
/** 數「relay.partners 被 UPDATE 了幾列」：用觸發器計數，證明沒掉的時候一個 UPDATE 都沒有（xmin 另外再證一次） */
async function updateProbe(db) {
  await db.exec(`create table public.upd_probe(n int not null); insert into public.upd_probe values (0);
    create function public.upd_probe_bump() returns trigger language plpgsql as $$ begin update public.upd_probe set n = n + 1; return null; end $$;
    create trigger upd_probe_t after update on relay.partners for each row execute function public.upd_probe_bump();`)
  return async () => Number((await rows(db, `select n from public.upd_probe`))[0].n)
}
async function withPartner(db) {
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1) }])
  await sync(db, [{ name: '乙', session_id: S(9), partner_id: P(9) }], PC2)
}

test('實跑：沒按過——usage 多三個欄位且一律出現（first_at 有值、since_at 與 since_total 是 null）；first_at 只看有用量的對話、取最早的', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await roster(db, ['甲'])
  await oldSession(db, P(1), S(7), '2026-10-01T00:00:00Z') // 更早開始、但沒有用量：不能算進 first_at
  await oldSession(db, P(1), S(8), '2026-11-01T00:00:00Z')
  await put(db, [u(S(8)), u(S(1))])
  const a = await agentOf(db, P(1))
  assert.deepEqual(Object.keys(a.usage).sort(), ['age_s', 'before', 'cache_read', 'compact', 'device', 'first_at', 'here', 'since_at', 'since_total', 'sub', 'total'])
  assert.equal(a.usage.since_at, null); assert.equal(a.usage.since_total, null)
  assert.equal(Date.parse(a.usage.first_at), Date.parse('2026-11-01T00:00:00Z'), '最早有用量的對話開始時間，不是 10 月那段沒用量的')
  assert.equal(a.usage.total, 2400)
  assert.equal((await partnerRow(db, P(1))).usage_since_at, null, '沒按過就沒有起算點')
  // 只有目前這段有用量時，first_at 就是目前這段的開始時間
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }])
  await put(db, [u(S(3))])
  const c = await agentOf(db, P(3))
  assert.ok(Math.abs(Date.now() - Date.parse(c.usage.first_at)) < 5 * 60e3, '剛開始的這段')
})

test('實跑：按下去——起算時間有值、起算後 0、全部不變；之後新增的用量算進起算後的量；沒有用量的夥伴沒有 usage 鍵', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await roster(db, ['甲'])
  await put(db, [u(S(1))])
  const r = await since(db)
  assert.equal(r.ok, true); assert.equal(r.since_total, 0)
  assert.deepEqual(Object.keys(r).sort(), ['ok', 'since_at', 'since_total'])
  assert.ok(Math.abs(Date.now() - Date.parse(r.since_at)) < 5 * 60e3)
  const a = await agentOf(db, P(1))
  assert.equal(a.usage.total, 1200, '全部不變')
  assert.equal(a.usage.since_total, 0)
  assert.equal(Date.parse(a.usage.since_at), Date.parse(r.since_at), '名單帶的起算時間＝按下去回的時間')
  assert.equal(await baseOf(db, P(1)), 1200)
  // 之後新增的用量
  await put(db, [u(S(1), { new_tokens: 1500 })])
  const b = await agentOf(db, P(1))
  assert.equal(b.usage.total, 1700); assert.equal(b.usage.since_total, 500)
  assert.equal(Date.parse(b.usage.since_at), Date.parse(r.since_at), '起算時間不跟著動')
  // 沒有用量的夥伴：沒有 usage 鍵（不放按鈕）
  assert.equal('usage' in (await agentOf(db, P(9), PC2)), false)
})

test('實跑：再按一次＝取代舊的起算點（起算時間更新、起算後回到 0）', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  const first = await since(db)
  await put(db, [u(S(1), { new_tokens: 1500 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 500)
  await new Promise(r => setTimeout(r, 30))
  const second = await since(db)
  assert.equal(second.ok, true); assert.equal(second.since_total, 0)
  assert.ok(Date.parse(second.since_at) > Date.parse(first.since_at), '起算時間換成這一次')
  const a = await agentOf(db, P(1))
  assert.equal(a.usage.since_total, 0); assert.equal(Date.parse(a.usage.since_at), Date.parse(second.since_at))
  assert.equal(await baseOf(db, P(1)), 1700, '起算點換成這一刻的全部')
  await put(db, [u(S(1), { new_tokens: 1600 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 100)
})

test('實跑：沒有用量資料的夥伴按「重新起算」被拒絕（no_usage），而且沒有存起算點', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  assert.deepEqual(await since(db), { ok: false, error: 'no_usage' }, '一筆用量都沒有')
  assert.deepEqual(await since(db, { actor: PC2, node: PC2, pid: P(9) }), { ok: false, error: 'no_usage' })
  // 只有舊對話有用量、目前這段還沒有：名單不帶 usage（也沒有按鈕），直接呼叫也一樣不能起算
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }])
  await oldSession(db, P(3), S(30))
  await put(db, [u(S(30))])
  assert.equal('usage' in (await agentOf(db, P(3))), false)
  assert.deepEqual(await since(db, { pid: P(3) }), { ok: false, error: 'no_usage' })
  for (const pid of [P(1), P(3), P(9)]) {
    const r = await partnerRow(db, pid)
    assert.deepEqual([r.usage_since_at, r.usage_since_base], [null, null], `${pid} 沒有存起算點`)
  }
})

test('實跑：本人簽章、簽章者擁有呼叫節點與目標夥伴所在節點、同租戶；格式不對先擋；失敗都不存起算點', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await db.exec(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster)
    values ('yyy1a1', '同租戶別人的', 'k9', 'bell-y', 'member', '${T1}', '${U2}', 'active', '電腦', 'windows', true)`)
  await sync(db, [{ name: '外人', session_id: S(5), partner_id: P(5) }], 'yyy1a1')
  await sync(db, [{ name: '別帳號', session_id: S(6), partner_id: P(6) }], OTHER)
  await put(db, [u(S(1))]); await put(db, [u(S(9))], PC2); await put(db, [u(S(5))], 'yyy1a1'); await put(db, [u(S(6))], OTHER)
  const no = async (o, error) => assert.deepEqual(await since(db, o), { ok: false, error }, JSON.stringify(o))
  await no({ user: null }, 'forbidden') // 沒簽章
  await no({ user: U2 }, 'forbidden') // 簽章的人不擁有呼叫節點
  await no({ actor: OTHER }, 'forbidden') // 呼叫節點不是簽章者的
  await no({ actor: 'nobody' }, 'forbidden')
  await no({ node: OTHER, pid: P(6) }, 'not_found') // 目標節點是別帳號的
  await no({ node: 'yyy1a1', pid: P(5) }, 'not_found') // 同租戶但目標節點不是簽章者的
  await no({ pid: P(9) }, 'not_found') // 夥伴在別的節點（同帳號）
  await no({ pid: P(6) }, 'not_found') // 夥伴在別帳號的節點
  await no({ pid: P(99) }, 'not_found') // 沒有這位夥伴
  await no({ node: PC2 }, 'not_found') // 節點是自己的、但夥伴不在那台
  for (const pid of ['bad', '', null, 'P_00000000000000000001', `${P(1)}x`, "p_' or true --"]) await no({ pid }, 'bad_request')
  await no({ node: null }, 'bad_request')
  const stored = await rows(db, `select partner_id from relay.partners where usage_since_at is not null or usage_since_base is not null`)
  assert.deepEqual(stored, [], '沒有任何一次失敗存了起算點')
  // 正確的簽章與擁有關係：成功（同一份資料）
  assert.equal((await since(db)).ok, true)
  assert.equal((await since(db, { actor: OTHER, user: U2, node: OTHER, pid: P(6) })).ok, true, '別帳號自己按自己的')
  assert.deepEqual((await rows(db, `select partner_id from relay.partners where usage_since_at is not null order by 1`)).map(r => r.partner_id), [P(1), P(6)])
})

test('實跑：舊對話被修剪——起算後的量不變、起算點不被降、usage_pruned 補回；同一段對話的用量被往下校準才把起算點降到全部加 usage_pruned，之後新增的用量照算', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1))])
  assert.equal((await since(db)).ok, true)
  assert.equal(await baseOf(db, P(1)), 2400)
  assert.equal(await prunedOf(db, P(1)), 0, '按下去時補回量歸 0（不是空）')
  await put(db, [u(S(1), { new_tokens: 1100 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 100)
  // 舊對話被修剪：名單上的「全部」2500 → 1300，起算後的量不變（補回 1200）
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)])
  const small = (await agentOf(db, P(1))).usage
  assert.equal(small.total, 1300, '名單上的「全部」照舊會因修剪變小（逐字不變）')
  assert.equal(small.since_total, 100, '起算後的量不因修剪少算')
  assert.equal(await prunedOf(db, P(1)), 1200)
  assert.equal(await baseOf(db, P(1)), 2400, '起算點不動')
  // 修剪之後寫入：全部加補回量沒掉到起算點以下 → 不降（以前這裡會把起算點降到 1350、起算後的量永久少 1200）
  assert.equal((await put(db, [u(S(1), { new_tokens: 1100 })])).unchanged, 1)
  assert.equal(await baseOf(db, P(1)), 2400)
  assert.equal((await put(db, [u(S(1), { new_tokens: 1150 })])).written, 1)
  assert.equal(await baseOf(db, P(1)), 2400, '被修剪的量已補回，不再把起算點降到新的全部')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 150)
  // 同一段對話的用量被往下校準（電腦重算得比先前小）：全部加補回量掉到起算點以下 → 起算點降到「全部加補回量」，起算後不為負
  assert.equal((await put(db, [u(S(1), { new_tokens: 500 })])).written, 1)
  assert.equal(await baseOf(db, P(1)), 1900, '起算點降到新的全部（700）加補回量（1200）')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 0)
  assert.equal(await prunedOf(db, P(1)), 1200, '補回量不動')
  // 之後新增的用量不被吞：每一點都算
  await put(db, [u(S(1), { new_tokens: 530 })])
  const grown = (await agentOf(db, P(1))).usage
  assert.equal(grown.total, 730); assert.equal(grown.since_total, 30)
  assert.equal(await baseOf(db, P(1)), 1900, '沒再掉就不再動')
  // 再一次被往下校準又再長：先只讀名單（起算後不為負、起算點不動），下一次真的寫進去才降
  await db.query(`update relay.partner_sessions set usage_new = 100 where session_id = $1`, [S(1)])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 0, '起算後的量不能是負的')
  assert.equal(await baseOf(db, P(1)), 1900, '只讀名單不改起算點')
  await put(db, [u(S(1), { new_tokens: 160 })])
  assert.equal(await baseOf(db, P(1)), 1560, '360 加補回量 1200')
  await put(db, [u(S(1), { new_tokens: 220 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 60)
})

test('實跑：沒掉就不寫——從沒按過、按過但沒掉（含修剪之後），寫入用量時 relay.partners 都沒有 UPDATE（觸發器計數與 xmin 都不動）；修剪補回與往下校準各寫一次', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await oldSession(db, P(1), S(8))
  const updates = await updateProbe(db)
  // 從沒按過：寫用量不碰夥伴那一列
  const c0 = await updates(); const x0 = await xminOf(db, P(1))
  await put(db, [u(S(8)), u(S(1))]); await put(db, [u(S(1), { new_tokens: 1100 })])
  assert.deepEqual([await updates(), await xminOf(db, P(1))], [c0, x0], '沒有起算點：沒有 UPDATE')
  await put(db, [u(S(1), { new_tokens: 1000 })])
  assert.equal((await since(db)).ok, true) // 起算點 2400
  const c1 = await updates(); const x1 = await xminOf(db, P(1))
  assert.equal(c1, c0 + 1, '按下去那一次寫了一次（探針量得到 UPDATE）')
  assert.notEqual(x1, x0)
  // 全部剛好等於起算點：只動快取欄位（全部不變）也有寫入，這時不算掉
  assert.equal((await put(db, [u(S(1), { cache_read_tokens: 9999 })])).written, 1)
  // 有起算點、全部一直往上長：每一輪都有寫進去，但都沒掉
  for (const n of [1100, 1300, 1700]) assert.equal((await put(db, [u(S(1), { new_tokens: n, cache_read_tokens: 9999 })])).written, 1)
  assert.equal((await put(db, [u(S(1), { new_tokens: 1700, cache_read_tokens: 9999 })])).unchanged, 1)
  assert.deepEqual([await updates(), await xminOf(db, P(1)), await baseOf(db, P(1))], [c1, x1, 2400], '沒掉：一個 UPDATE 都沒有、那一列沒被改寫')
  // 舊對話被修剪：觸發器把它的量補回，正好寫一次（補回量），起算點不動
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)])
  const c2 = await updates(); const x2 = await xminOf(db, P(1))
  assert.equal(c2, c1 + 1, '修剪補回寫一次')
  assert.notEqual(x2, x1)
  assert.deepEqual([await prunedOf(db, P(1)), await baseOf(db, P(1))], [1200, 2400])
  // 修剪之後寫入用量：已補回，沒掉，一個 UPDATE 都沒有（以前這裡會降起算點）
  assert.equal((await put(db, [u(S(1), { new_tokens: 1750 })])).written, 1)
  assert.deepEqual([await updates(), await xminOf(db, P(1)), await baseOf(db, P(1))], [c2, x2, 2400], '修剪之後沒掉：不降、不寫')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 750)
  // 同一段對話的用量被往下校準：掉了才寫，而且只寫一次
  await put(db, [u(S(1), { new_tokens: 300 })])
  assert.equal(await updates(), c2 + 1, '掉了才寫，而且只寫一次')
  assert.notEqual(await xminOf(db, P(1)), x2)
  assert.equal(await baseOf(db, P(1)), 1700)
  const c3 = await updates()
  await put(db, [u(S(1), { new_tokens: 350 })])
  assert.equal(await updates(), c3, '降了之後又往上長，不再寫')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 50)
})

// ---- 修剪補回（審查者指出的缺陷：起算後已累加量 d 不小於被刪的量 P 時，起算後的量永久少 P）----
const OLD = i => `old-${String(i).padStart(4, '0')}-aaaa`
const prunedOf = async (db, pid) => { const r = await partnerRow(db, pid); return r.usage_pruned == null ? null : Number(r.usage_pruned) }
/** 一位夥伴有 count 段「已結束」的舊對話（開始時間由舊到新、編號 1 最舊；每段用量新送出 1000 加輸出 200＝1200）。relay 換視窗時只留最新 50 筆、刪最舊的已結束對話 */
async function manyOld(db, pid, count = 50, withUsage = true) {
  await db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at, ended_at)
    select $1, 'old-' || lpad(i::text, 4, '0') || '-aaaa', now() - interval '2 days' + i * interval '1 minute', now() - interval '1 day'
      from generate_series(1, $2::int) i`, [pid, count])
  if (withUsage) {
    await db.query(`update relay.partner_sessions set usage_new = 1000, usage_out = 200, usage_cache_read = 0, usage_sub = 0, usage_compact = 0,
      usage_node = $2, usage_at = now(), usage_seen_at = now() where partner_id = $1 and session_id like 'old-%'`, [pid, PC])
  }
}
const switchWindow = (db, session, pid = P(1), name = '甲') => sync(db, [{ name, session_id: session, partner_id: pid }])
const sessionCount = async (db, pid) => (await rows(db, `select count(*)::int c from relay.partner_sessions where partner_id = $1`, [pid]))[0].c

/** 50 段舊對話（各 1200）加目前這段 S(1)（1200，之後加 bump）、按下起算（起算點 61200），再用真實的同步函式換視窗：relay 刪最舊的已結束對話（old-0001、old-0002，共 2400＝P） */
async function pruneByRealSync(db, bumpNew, nextUsage) {
  await withPartner(db)
  await manyOld(db, P(1), 50)
  await put(db, [u(S(1))])
  assert.equal((await agentOf(db, P(1))).usage.total, 61200)
  assert.equal((await since(db)).ok, true)
  assert.deepEqual([await baseOf(db, P(1)), await prunedOf(db, P(1))], [61200, 0])
  await put(db, [u(S(1), { new_tokens: bumpNew })]) // 起算後新增 d＝bumpNew − 1000
  assert.equal((await agentOf(db, P(1))).usage.since_total, bumpNew - 1000)
  assert.equal(await sessionCount(db, P(1)), 51)
  await switchWindow(db, S(2)) // 換視窗：S(1) 結束、S(2) 開始，超過 50 筆的最舊兩段被刪
  assert.equal(await sessionCount(db, P(1)), 50)
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_sessions where partner_id = $1 and session_id in ($2, $3)`, [P(1), OLD(1), OLD(2)]))[0].c, 0, '被刪的正是最舊的兩段')
  assert.equal(await prunedOf(db, P(1)), 2400, '被刪兩段各 1200 補回夥伴')
  assert.equal(await baseOf(db, P(1)), 61200, '起算點不動')
  await put(db, [u(S(2), nextUsage)]) // 新視窗開始有用量，名單才又帶 usage
  return (await agentOf(db, P(1))).usage
}

test('實跑：起算後對話超過 50 筆、換視窗被修剪——d 不小於 P 時起算後的量仍等於 d（修法前永久少 P，審查者實證）', { skip }, async () => {
  const db = await boot()
  const a = await pruneByRealSync(db, 5000, { new_tokens: 700, output_tokens: 300 }) // d＝4000、P＝2400
  assert.equal(a.total, 48 * 1200 + 5200 + 1000, '名單上的「全部」照舊會因修剪變小')
  assert.equal(a.since_total, 4000 + 1000, '起算後的量＝起算後新增的 4000 加新視窗的 1000，沒有被修剪吃掉 2400（修法前是 2600）')
  assert.equal(await baseOf(db, P(1)), 61200, '寫入新視窗的用量也沒有把起算點降下去')
})

test('實跑：起算後被修剪的量比新增的還大（d 小於 P）——起算點不被降、起算後的量仍等於新增的量', { skip }, async () => {
  const db = await boot()
  const a = await pruneByRealSync(db, 1500, { new_tokens: 100, output_tokens: 0 }) // d＝500、P＝2400：全部掉到起算點以下
  assert.equal(a.total, 48 * 1200 + 1700 + 100)
  assert.ok(a.total < 61200, '全部確實掉到起算點以下')
  assert.equal(a.since_total, 500 + 100, '起算後的量＝新增的 500 加新視窗的 100')
  assert.equal(await baseOf(db, P(1)), 61200, '被修剪的量已補回，起算點不降')
})

test('實跑：連續多次換視窗修剪——usage_pruned 逐次累加，起算後的量＝各視窗起算後新增的合計', { skip }, async () => {
  const db = await boot()
  await pruneByRealSync(db, 1500, { new_tokens: 700, output_tokens: 300 }) // d＝500；S(2) 用量 1000；補回 2400
  await switchWindow(db, S(3)) // 51 筆 → 刪 old-0003
  assert.equal(await prunedOf(db, P(1)), 3600)
  await put(db, [u(S(3), { new_tokens: 400, output_tokens: 100 })])
  await switchWindow(db, S(4)) // 再刪 old-0004
  assert.equal(await prunedOf(db, P(1)), 4800)
  await put(db, [u(S(4), { new_tokens: 200, output_tokens: 50 })])
  assert.equal(await sessionCount(db, P(1)), 50)
  const a = (await agentOf(db, P(1))).usage
  assert.equal(a.total, 46 * 1200 + 1700 + 1000 + 500 + 250, '名單上的「全部」＝還在的各段合計')
  assert.equal(a.since_total, 500 + 1000 + 500 + 250, '起算後的量＝S(1) 新增 500、S(2) 1000、S(3) 500、S(4) 250')
  assert.equal(await baseOf(db, P(1)), 61200)
})

test('實跑：沒按過起算的夥伴被刪對話——relay.partners 完全沒有 UPDATE（觸發器計數與 xmin 都不動、usage_pruned 維持空）；換視窗修剪時也不多一個 UPDATE', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await manyOld(db, P(1), 5)
  await put(db, [u(S(1))])
  const updates = await updateProbe(db)
  const c0 = await updates(); const x0 = await xminOf(db, P(1))
  // 一句 DELETE 刪三段有用量的舊對話
  await db.query(`delete from relay.partner_sessions where partner_id = $1 and session_id in ($2, $3, $4)`, [P(1), OLD(1), OLD(2), OLD(3)])
  assert.equal(await sessionCount(db, P(1)), 3, '真的刪掉了（觸發器不攔刪除）')
  assert.deepEqual([await updates(), await xminOf(db, P(1)), await prunedOf(db, P(1))], [c0, x0, null], '沒有起算點：沒有 UPDATE、那一列沒被改寫、補回量維持空')
  // 真實的同步函式換視窗修剪：沒按過的夥伴比不用修剪的夥伴不多任何 UPDATE；按過的夥伴每刪一段有用量的對話多一個
  const deltaOf = async fn => { const b = await updates(); await fn(); return (await updates()) - b }
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }, { name: '丁', session_id: S(4), partner_id: P(4) }, { name: '戊', session_id: S(5), partner_id: P(5) }])
  await manyOld(db, P(3), 3) // 不用修剪
  await manyOld(db, P(4), 50) // 要修剪、沒按過
  await manyOld(db, P(5), 50) // 要修剪、按過
  await put(db, [u(S(5))])
  assert.equal((await since(db, { pid: P(5) })).ok, true)
  const dNoPrune = await deltaOf(() => switchWindow(db, S(13), P(3), '丙'))
  const dPruneNoSince = await deltaOf(() => switchWindow(db, S(14), P(4), '丁'))
  const dPruneSince = await deltaOf(() => switchWindow(db, S(15), P(5), '戊'))
  assert.equal(await sessionCount(db, P(3)), 5); assert.equal(await sessionCount(db, P(4)), 50); assert.equal(await sessionCount(db, P(5)), 50)
  assert.equal(dPruneNoSince, dNoPrune, '沒按過的夥伴被修剪：沒有任何多出來的 UPDATE')
  assert.equal(dPruneSince, dNoPrune + 2, '按過的夥伴被修剪兩段有用量的對話：多兩個 UPDATE（每段一個）')
  assert.equal(await prunedOf(db, P(4)), null); assert.equal(await prunedOf(db, P(3)), null)
  assert.equal(await prunedOf(db, P(5)), 2400)
})

test('實跑：再按一次起算＝補回量歸 0；之後的修剪從 0 重新累加', { skip }, async () => {
  const db = await boot()
  await pruneByRealSync(db, 1500, { new_tokens: 700, output_tokens: 300 })
  assert.equal(await prunedOf(db, P(1)), 2400)
  const total = (await agentOf(db, P(1))).usage.total // 48 段舊的＋S(1) 1700＋S(2) 1000
  const r = await since(db)
  assert.equal(r.ok, true); assert.equal(r.since_total, 0)
  assert.deepEqual([await baseOf(db, P(1)), await prunedOf(db, P(1))], [total, 0], '起算點換成這一刻的全部、補回量歸 0（不是空）')
  assert.equal((await agentOf(db, P(1))).usage.since_total, 0)
  await put(db, [u(S(2), { new_tokens: 800, output_tokens: 300 })]) // 起算後 S(2) 多 100
  assert.equal((await agentOf(db, P(1))).usage.since_total, 100)
  await switchWindow(db, S(3)) // 刪 old-0003
  assert.equal(await prunedOf(db, P(1)), 1200, '從 0 重新累加，不帶上一個起算點的補回量')
  await put(db, [u(S(3), { new_tokens: 50, output_tokens: 0 })])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 150)
})

test('實跑：usage_pruned 只算有用量（usage_at 不為空）的對話；輸出或新送出缺值當 0；沒有用量的對話被刪不寫、不累加', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  assert.equal((await since(db)).ok, true)
  const ins = (s, cols) => db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at, ended_at${cols.names}) values ($1, $2, now() - interval '1 day', now() - interval '1 hour'${cols.vals})`, [P(1), s])
  const none = { names: '', vals: '' }
  const outNull = { names: ', usage_new, usage_at', vals: ', 500, now()' }
  const newNull = { names: ', usage_out, usage_at', vals: ', 70, now()' }
  const noAt = { names: ', usage_new, usage_out', vals: ', 777, 33' } // 有數字、但 usage_at 空：不算進「全部」（見 relay.partner_usage_json），也就不補
  await ins(OLD(1), none); await ins(OLD(2), noAt); await ins(OLD(3), outNull); await ins(OLD(4), newNull)
  await giveOld(db, OLD(5), 1000, 200)
  const updates = await updateProbe(db)
  const c0 = await updates()
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(1)])
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(2)])
  assert.deepEqual([await updates(), await prunedOf(db, P(1))], [c0, 0], '沒有用量的對話（含 usage_at 空但有數字的）被刪：不寫、不累加')
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(3)])
  assert.equal(await prunedOf(db, P(1)), 500, '輸出缺值當 0')
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(4)])
  assert.equal(await prunedOf(db, P(1)), 570, '新送出缺值當 0')
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(5)])
  assert.equal(await prunedOf(db, P(1)), 1770, '新送出加輸出都算（輸出 200 不能漏）')
  assert.equal(await updates(), c0 + 3, '每段有用量的對話一個 UPDATE')
  // 一句 DELETE 刪多段：逐段累加
  await giveOld(db, OLD(6), 100, 10); await giveOld(db, OLD(7), 200, 20)
  await db.query(`delete from relay.partner_sessions where session_id in ($1, $2)`, [OLD(6), OLD(7)])
  assert.equal(await prunedOf(db, P(1)), 1770 + 330)
  // 補回量是空的（有起算點、補回量欄位空）：名單的起算後的量照常有值，觸發器從 0 起算
  await put(db, [u(S(1), { new_tokens: 1100 })]) // 起算後新增 100
  await db.query(`update relay.partners set usage_pruned = null where partner_id = $1`, [P(1)])
  assert.equal((await agentOf(db, P(1))).usage.since_total, 100, '補回量空值當 0，起算後的量照算、不變成空也不變成 0')
  await giveOld(db, OLD(8), 40, 2)
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [OLD(8)])
  assert.equal(await prunedOf(db, P(1)), 42)
})
async function giveOld(db, session, n, o) {
  await db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at, ended_at, usage_new, usage_out, usage_at)
    values ($1, $2, now() - interval '1 day', now() - interval '1 hour', $3, $4, now())`, [P(1), session, n, o])
}

test('實跑：觸發器不擋任何原本能成功的刪除——夥伴整列被刪（外鍵連動、每日清理）、指定接班併對話、同一交易內多次更新同一列、封存', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  // 1. 夥伴整列被刪（連動刪除它的對話）：每日清理那一句，起算過的、沒起算過的一起；別的夥伴不受影響
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }, { name: '丁', session_id: S(4), partner_id: P(4) }])
  for (const p of [P(1), P(3), P(4)]) await manyOld(db, p, 3)
  await put(db, [u(S(1)), u(S(3)), u(S(4))])
  assert.equal((await since(db)).ok, true); assert.equal((await since(db, { pid: P(3) })).ok, true) // P(4) 沒按過
  await db.query(`update relay.partners set updated_at = now() - interval '200 days' where partner_id in ($1, $2, $3)`, [P(1), P(3), P(4)])
  const nineXmin = await xminOf(db, P(9))
  await db.exec(`delete from relay.partners where updated_at < now() - interval '180 days';`) // 20261022000100 的 asn-partners-purge 排程原句
  assert.deepEqual(await rows(db, `select partner_id from relay.partners order by 1`), [{ partner_id: P(9) }], '起算過、沒起算過的夥伴都刪掉了')
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_sessions where partner_id <> $1`, [P(9)]))[0].c, 0, '對話跟著連動刪除')
  assert.equal(await xminOf(db, P(9)), nineXmin, '別的夥伴那一列沒被碰')
  // 2. 指定接班併對話（前任有起算點、併完要修剪）：函式本身鎖著前任那一列、又更新它，觸發器不能讓它出錯
  await sync(db, [{ name: '前任', session_id: S(1), partner_id: P(1) }], PC2)
  await db.query(`delete from relay.roster where node = $1`, [PC2])
  await manyOld(db, P(1), 50)
  await put(db, [u(S(1))], PC2)
  assert.equal((await since(db, { actor: PC2, node: PC2 })).ok, true) // 起算點＝50×1200＋1200
  await sync(db, [{ name: '新人', session_id: S(2), partner_id: P(2) }])
  await put(db, [u(S(2), { new_tokens: 600, output_tokens: 200 })])
  const done = await one(db, `public.asn_relay_partner_succeed($1, $2, $3, $4, $5)`, [U1, PC, P(1), PC, '新人'])
  assert.deepEqual(done, { ok: true, partner_id: P(1) })
  assert.equal(await sessionCount(db, P(1)), 50, '併完之後修剪回 50 筆')
  assert.equal(await prunedOf(db, P(1)), 2400, '接班併對話時被修剪的兩段也補回')
  const a = (await agentOf(db, P(1), PC)).usage
  assert.equal(a.since_total, 800, '起算後的量＝併進來的新視窗那 800（不被修剪吃掉）')
  // 3. 同一個交易裡先更新夥伴那一列、刪對話（觸發器再更新同一列）、再更新一次：不報錯，補回量正確
  await db.exec(`begin;
    update relay.partners set updated_at = now() where partner_id = '${P(1)}';
    delete from relay.partner_sessions where partner_id = '${P(1)}' and session_id in ('${OLD(3)}', '${OLD(4)}', '${OLD(5)}');
    update relay.partners set updated_at = now() where partner_id = '${P(1)}';
    commit;`)
  assert.equal(await prunedOf(db, P(1)), 2400 + 3600)
  // 4. 封存：不碰夥伴那一列，也不動補回量
  const x = await xminOf(db, P(1))
  const arch = await one(db, `public.asn_relay_partner_archive($1, $2::uuid, $3, $4, $5, $6)`, [PC, U1, PC, '新人', P(1), true])
  assert.equal(arch.ok, true)
  assert.deepEqual([await xminOf(db, P(1)), await prunedOf(db, P(1))], [x, 6000])
})

test('實跑：夥伴換視窗（目前對話換掉）起算點不變，新視窗的用量接著往起算後的量累計', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  const r = await since(db)
  const before = await partnerRow(db, P(1))
  await sync(db, [{ name: '甲', session_id: S(2), partner_id: P(1) }])
  assert.equal((await rows(db, `select current_session s from relay.partners where partner_id = $1`, [P(1)]))[0].s, S(2), '真的換了視窗')
  assert.equal('usage' in (await agentOf(db, P(1))), false, '新視窗還沒有用量：名單暫時不帶 usage')
  const mid = await partnerRow(db, P(1))
  assert.equal(String(mid.usage_since_at), String(before.usage_since_at)); assert.equal(Number(mid.usage_since_base), 1200)
  await put(db, [u(S(2), { new_tokens: 700, output_tokens: 300 })])
  const a = (await agentOf(db, P(1))).usage
  assert.equal(a.here, 1000); assert.equal(a.before, 1200); assert.equal(a.total, 2200)
  assert.equal(a.since_total, 1000, '起算後＝新視窗的量')
  assert.equal(Date.parse(a.since_at), Date.parse(r.since_at), '起算時間沒變')
  assert.equal(await baseOf(db, P(1)), 1200)
})

test('實跑：舊資料形狀——在線列、離線列（名單來源與補的已關夥伴）都帶三個新欄位；沒有用量的夥伴沒有 usage 鍵', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await sync(db, [{ name: '丙', session_id: S(3), partner_id: P(3) }, { name: '丁', session_id: S(4), partner_id: P(4) }])
  await roster(db, ['甲', '丙']) // 丁不在名單：只靠夥伴資料補成離線列
  await put(db, [u(S(1)), u(S(3)), u(S(4))])
  const keys = ['first_at', 'since_at', 'since_total']
  const on = await agentOf(db, P(1))
  assert.equal(on.online, true)
  for (const k of keys) assert.ok(k in on.usage, `在線列有 ${k}`)
  await db.query(`update relay.roster set seen_at = now() - interval '2 days' where node = $1 and partner_id = $2`, [PC, P(3)])
  const off = await agentOf(db, P(3))
  assert.equal(off.online, false)
  for (const k of keys) assert.ok(k in off.usage, `名單來源的離線列有 ${k}`)
  const filled = await agentOf(db, P(4))
  assert.equal(filled.online, false)
  for (const k of keys) assert.ok(k in filled.usage, `補的已關夥伴有 ${k}`)
  assert.deepEqual([off.usage.since_at, off.usage.since_total, filled.usage.since_at, filled.usage.since_total], [null, null, null, null])
  assert.equal('usage' in (await agentOf(db, P(9), PC2)), false, '沒有用量資料的夥伴沒有 usage')
  // 按下去之後，三種列都看得到起算後的量
  assert.equal((await since(db, { pid: P(3) })).ok, true); assert.equal((await since(db, { pid: P(4) })).ok, true); assert.equal((await since(db)).ok, true)
  await put(db, [u(S(1), { new_tokens: 1050 }), u(S(3), { new_tokens: 1060 }), u(S(4), { new_tokens: 1070 })])
  assert.deepEqual([(await agentOf(db, P(1))).usage.since_total, (await agentOf(db, P(3))).usage.since_total, (await agentOf(db, P(4))).usage.since_total], [50, 60, 70])
  for (const pid of [P(1), P(3), P(4)]) assert.equal(typeof (await agentOf(db, pid)).usage.since_at, 'string')
})

test('實跑：新函式與觸發器函式不開放給匿名與登入角色；觸發器是刪除前逐列、只有一個；本張可重跑、資料（起算點與補回量）不變', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1))])
  const r = await since(db)
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)])
  assert.equal(await prunedOf(db, P(1)), 1200)
  for (const sig of ['public.asn_relay_partner_usage_since(text, uuid, text, text)', 'public.asn_relay_partner_usage_put(text, jsonb)', 'relay.partner_usage_json(text)', 'relay.partner_session_add_usage_pruned()']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await rows(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, sig]))[0].ok, false, `${role} ${sig}`)
    }
  }
  assert.equal((await rows(db, `select has_function_privilege('service_role', 'public.asn_relay_partner_usage_since(text, uuid, text, text)', 'execute') ok`))[0].ok, true)
  assert.equal((await rows(db, `select proacl::text a from pg_proc where oid = 'relay.partner_session_add_usage_pruned()'::regprocedure`))[0].a.split(/[{,}]/).some(x => x.startsWith('=')), false, '觸發器函式沒有 public 的執行權（acl 裡沒有被授權者為空的那一筆）')
  const trg = () => rows(db, `select tgtype::int t, tgenabled e, tgrelid::regclass::text rel, tgfoid::regproc::text fn from pg_trigger where tgname = 'partner_sessions_add_usage_pruned'`)
  assert.deepEqual(await trg(), [{ t: 1 + 2 + 8, e: 'O', rel: 'relay.partner_sessions', fn: 'relay.partner_session_add_usage_pruned' }], '逐列（1）、刪除之前（2）、刪除（8）；啟用中')
  await db.exec(mig)
  await db.exec(mig)
  assert.equal((await trg()).length, 1, '重跑不會多出第二個觸發器')
  const a = (await agentOf(db, P(1))).usage
  assert.equal(Date.parse(a.since_at), Date.parse(r.since_at)); assert.equal(a.since_total, 0); assert.equal(await baseOf(db, P(1)), 2400)
  assert.equal(await prunedOf(db, P(1)), 1200, '重跑不動補回量')
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname in ('asn_relay_partner_usage_since', 'asn_relay_partner_usage_put', 'partner_usage_json', 'partner_session_add_usage_pruned')`))[0].c, 4, '沒有多出同名函式')
  await db.query(`insert into relay.partner_sessions(partner_id, session_id, usage_at, usage_new, usage_out) values ($1, $2, now(), 10, 5)`, [P(1), S(7)])
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(7)])
  assert.equal(await prunedOf(db, P(1)), 1215, '重跑之後觸發器照常補回')
})

test('實跑：回復檔——兩支函式回到上一版（資料庫裡的函式本體與套用前相同）、新函式、觸發器、觸發器函式與三個新欄位消失、刪對話不再有額外動作、用量與名單照常', { skip }, async () => {
  const [db, prev] = [await boot(), await bootBase(f => f < F)]
  await withPartner(db)
  await roster(db, ['甲'])
  await oldSession(db, P(1), S(8))
  await put(db, [u(S(8)), u(S(1))])
  assert.equal((await since(db)).ok, true)
  assert.ok('since_total' in (await agentOf(db, P(1))).usage)
  const hasTrigger = async () => (await rows(db, `select count(*)::int c from pg_trigger where tgname = 'partner_sessions_add_usage_pruned'`))[0].c
  assert.equal(await hasTrigger(), 1)
  await db.exec(down)
  const a = await agentOf(db, P(1))
  assert.deepEqual(Object.keys(a.usage).sort(), ['age_s', 'before', 'cache_read', 'compact', 'device', 'here', 'sub', 'total'], '名單的 usage 回到原本八個欄位')
  assert.equal(a.usage.total, 2400)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name in ('usage_since_at', 'usage_since_base', 'usage_pruned')`))[0].c, 0, '三個新欄位刪掉了')
  assert.equal(await hasTrigger(), 0, '觸發器刪掉了')
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = 'partner_session_add_usage_pruned'`))[0].c, 0, '觸發器函式刪掉了')
  assert.equal((await rows(db, `select count(*)::int c from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relname = 'partner_sessions' and not t.tgisinternal`))[0].c, 0, '對話表上沒有留下任何觸發器')
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)]) // 回復之後刪對話照樣成功（沒有觸發器、沒有欄位可累加）
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = 'asn_relay_partner_usage_since'`))[0].c, 0, '新函式刪掉了')
  const src = db2 => rows(db2, `select proname, prosrc from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json') order by proname`)
  assert.deepEqual(await src(db), await src(prev), '兩支函式本體與套用前逐字相同')
  assert.equal(Number((await rows(db, `select usage_new from relay.partner_sessions where session_id = $1`, [S(1)]))[0].usage_new), 1000, '已存的用量保留')
  assert.equal((await put(db, [u(S(1), { new_tokens: 2000 })])).written, 1, '回復後用量照常寫入')
  assert.equal((await agentOf(db, P(1))).usage.total, 2200, 'S(8) 已刪、只剩目前這段')
  // 再套一次本張：回來，起算點是空的（回復時已刪），觸發器也回來了
  await db.exec(mig)
  assert.equal((await agentOf(db, P(1))).usage.since_total, null)
  assert.equal(await hasTrigger(), 1)
  assert.equal((await since(db)).ok, true)
  assert.equal(await prunedOf(db, P(1)), 0)
})

test('實跑：回復檔在 usage_pruned > 0 的狀態下——乾淨還原（觸發器、觸發器函式、三個欄位都消失、函式本體回到上一版），回復之後刪有用量的對話與換視窗修剪照樣成功', { skip }, async () => {
  const [db, prev] = [await boot(), await bootBase(f => f < F)]
  await withPartner(db)
  await oldSession(db, P(1), S(8)); await oldSession(db, P(1), S(7))
  await put(db, [u(S(8)), u(S(7)), u(S(1))])
  assert.equal((await since(db)).ok, true)
  // 起算之後修剪掉一段有用量的舊對話：補回量大於 0。回復要在這個狀態下做（欄位裡有值、觸發器剛累加過）
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(8)])
  assert.equal(await prunedOf(db, P(1)), 1200, '回復之前補回量大於 0')
  const count = async (sql, args) => (await rows(db, sql, args))[0].c
  assert.equal(await count(`select count(*)::int c from pg_trigger where tgname = 'partner_sessions_add_usage_pruned'`), 1, '回復之前觸發器在')
  await db.exec(down)
  assert.equal(await count(`select count(*)::int c from pg_trigger where tgname = 'partner_sessions_add_usage_pruned'`), 0, '觸發器刪掉了')
  assert.equal(await count(`select count(*)::int c from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relname = 'partner_sessions' and not t.tgisinternal`), 0, '對話表上沒有留下任何觸發器')
  assert.equal(await count(`select count(*)::int c from pg_proc where proname = 'partner_session_add_usage_pruned'`), 0, '觸發器函式刪掉了')
  assert.equal(await count(`select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name in ('usage_since_at', 'usage_since_base', 'usage_pruned')`), 0, '三個新欄位（含有值的 usage_pruned）都刪掉了')
  assert.equal(await count(`select count(*)::int c from pg_proc where proname = 'asn_relay_partner_usage_since'`), 0, '新函式刪掉了')
  const src = db2 => rows(db2, `select proname, prosrc from pg_proc where proname in ('asn_relay_partner_usage_put', 'partner_usage_json') order by proname`)
  assert.deepEqual(await src(db), await src(prev), '兩支函式本體與套用前逐字相同')
  // 回復之後刪有用量的對話照樣成功（只刪欄位、觸發器還在的話，這裡會報 column "usage_pruned" does not exist）
  await db.query(`delete from relay.partner_sessions where session_id = $1`, [S(7)])
  assert.equal(await count(`select count(*)::int c from relay.partner_sessions where session_id = $1`, [S(7)]), 0, '真的刪掉了')
  // 真實的同步函式換視窗修剪（relay 每次換視窗都走這條）：被刪的兩段都有用量，同步整輪沒有回滾
  await manyOld(db, P(1), 50)
  await switchWindow(db, S(2))
  assert.equal(await sessionCount(db, P(1)), 50, '換視窗照常修剪回 50 筆')
  assert.equal(await count(`select count(*)::int c from relay.partner_sessions where partner_id = $1 and session_id in ($2, $3)`, [P(1), OLD(1), OLD(2)]), 0, '被刪的正是最舊的兩段')
  assert.equal(await count(`select count(*)::int c from relay.partners where current_session = $1`, [S(2)]), 1, '新視窗接上了')
  assert.equal((await put(db, [u(S(2))])).written, 1, '回復後用量照常寫入')
})
