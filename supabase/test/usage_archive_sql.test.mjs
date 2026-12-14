import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, PC2, P, S, T1, U1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261211150000_usage_archive.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const squash = sql => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
const body = (sql, name) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 5) + 11)
}
const PRUNE = 'relay.partner_session_add_usage_pruned'
const JSON_FN = 'relay.partner_usage_json'
const PUT = 'public.asn_relay_partner_usage_put'
const SINCE = 'public.asn_relay_partner_usage_since'
const SUCCEED = 'public.asn_relay_partner_succeed'
const FNS = [PRUNE, JSON_FN, PUT, SINCE, SUCCEED]
const previous = fn => read(files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${fn}(`)).at(-1))
const prevFn = fn => squash(body(previous(fn), fn))
const nowFn = fn => squash(body(mig, fn))

const boot = () => bootBase(f => f <= F)
const bootOld = () => bootBase(f => f < F)
const put = (db, list, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(list)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const reset = (db, pid = P(1), node = PC) => one(db, `public.asn_relay_partner_usage_since($1, $2, $3, $4)`, [node, U1, node, pid])
const usageOf = (db, pid = P(1)) => one(db, `relay.partner_usage_json($1)`, [pid])
const window1 = (db, i, node = PC) => sync(db, [{ name: '甲', session_id: S(i), partner_id: P(1) }], node)
const sessions = async (db, pid) => (await rows(db, `select count(*)::int c from relay.partner_sessions where partner_id = $1`, [pid]))[0].c

async function windows(db, from, to) {
  const totals = []
  for (let i = from; i <= to; i++) {
    await window1(db, i)
    await put(db, [u(S(i))])
    totals.push((await usageOf(db)).total)
  }
  return totals
}

const seed = (db, pid, prefix, count, daysAgo) => db.query(
  `insert into relay.partner_sessions(partner_id, session_id, started_at, ended_at, usage_new, usage_out, usage_cache_read, usage_sub, usage_compact, usage_node, usage_at, usage_seen_at)
   select $1, $2 || '-' || lpad(i::text, 4, '0') || '-aaaa', now() - make_interval(days => $4) + i * interval '1 minute', now() - interval '1 hour',
          1000, 200, 0, 0, 0, $5, now() - interval '1 hour', now() - interval '1 hour'
     from generate_series(1, $3::int) i`, [pid, prefix, count, daysAgo, PC])

test('靜態：版本號不撞；只加一個可空欄位、只重寫五支函式、不刪資料；權限照舊；有回復檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261211150000_')).length, 1)
  const c = squash(mig)
  assert.deepEqual([...c.matchAll(/add column if not exists (\w+) (\w+)/g)].map(m => `${m[1]} ${m[2]}`), ['usage_pruned_first_at timestamptz'])
  assert.deepEqual([...c.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), FNS)
  assert.doesNotMatch(c, /drop |truncate|delete from relay\.(?!partner_sessions s |partners where partner_id = v_n\.partner_id)|grant [^;]*to (anon|authenticated|public)|create trigger/)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const acl = sql => squash(sql).match(/(revoke|grant) [^;]*;/g)
  assert.deepEqual(acl(down), acl(mig))
  assert.equal(acl(mig).filter(s => s.startsWith('grant')).length, 2)
})

test('靜態：五支函式和上一版只差這張要改的地方', () => {
  assert.equal(nowFn(PRUNE).replace(', usage_pruned_first_at = least(usage_pruned_first_at, old.started_at)', ''),
    prevFn(PRUNE).replace(' and usage_since_at is not null', ''))
  const json = nowFn(JSON_FN)
    .replace("'before', b.v + coalesce(p.usage_pruned, 0),", "'before', b.v,")
    .replace("'total', c.usage_new + c.usage_out + b.v + coalesce(p.usage_pruned, 0),", "'total', c.usage_new + c.usage_out + b.v,")
    .replace("'first_at', least(f.v, p.usage_pruned_first_at),", "'first_at', f.v,")
  assert.equal(json, prevFn(JSON_FN))
  const putBack = nowFn(PUT)
    .replace('set usage_since_base = t.total from', 'set usage_since_base = t.total + coalesce(q.usage_pruned, 0) from')
    .replace('and t.total < q.usage_since_base', 'and t.total + coalesce(q.usage_pruned, 0) < q.usage_since_base')
  assert.equal(putBack, prevFn(PUT))
  assert.equal(nowFn(SINCE).replace('usage_since_base = v_total where', 'usage_since_base = v_total, usage_pruned = 0 where'), prevFn(SINCE))
  const carry = ' update relay.partners set usage_pruned = coalesce(usage_pruned, 0) + v_n.usage_pruned, usage_pruned_first_at = least(usage_pruned_first_at, v_n.usage_pruned_first_at) where partner_id = v_p.partner_id and v_n.usage_pruned is not null;'
  assert.ok(nowFn(SUCCEED).includes(carry))
  assert.equal(nowFn(SUCCEED).replace(carry, ''), prevFn(SUCCEED))
})

test('靜態：回復檔把五支函式換回上一版、最後才拿掉新欄位', () => {
  for (const fn of FNS) assert.equal(squash(body(down, fn)), prevFn(fn), fn)
  const c = squash(down)
  assert.ok(c.indexOf('drop column if exists usage_pruned_first_at') > c.lastIndexOf('create or replace function'))
  assert.equal(c.split('drop ').length - 1, 1)
})

test('實跑：同一位夥伴開到第 51、52 個視窗，「全部」一路不變小、起算日還是第一個視窗那天', { skip }, async () => {
  const db = await boot()
  await window1(db, 1)
  await db.query(`update relay.partner_sessions set started_at = now() - interval '30 days' where session_id = $1`, [S(1)])
  await put(db, [u(S(1))])
  const first = (await usageOf(db)).first_at
  const totals = await windows(db, 2, 52)
  assert.equal(await sessions(db, P(1)), 50)
  assert.deepEqual(totals, totals.map((_, i) => (i + 2) * 1200))
  const now = await usageOf(db)
  assert.equal(now.total, 52 * 1200)
  assert.equal(now.before, 51 * 1200)
  assert.equal(now.here, 1200)
  assert.equal(now.first_at, first)
  const list = await one(db, `public.asn_relay_list($1::uuid)`, [T1])
  const me = list.find(x => x.id === PC)
  assert.equal([...me.agents, ...me.offline_agents].find(a => a.partner_id === P(1)).usage.total, 52 * 1200)
})

test('實跑：舊程式同樣開 52 個視窗，「全部」停在 50 個視窗的量（這張要修的毛病）', { skip }, async () => {
  const db = await bootOld()
  const totals = await windows(db, 1, 52)
  assert.equal(totals.at(-1), 50 * 1200)
})

test('實跑：清掉舊對話之後按「重新起算」，「全部」不變、起算後從 0 算起，往下校準也不會重複加', { skip }, async () => {
  const db = await boot()
  await window1(db, 1)
  await seed(db, P(1), 'old', 52, 3)
  await put(db, [u(S(1))])
  await window1(db, 2)
  await put(db, [u(S(2))])
  const before = (await usageOf(db)).total
  assert.equal(before, 54 * 1200)
  assert.equal((await reset(db)).ok, true)
  let now = await usageOf(db)
  assert.deepEqual([now.total, now.since_total], [before, 0])
  await put(db, [u(S(2), { new_tokens: 1500 })])
  now = await usageOf(db)
  assert.deepEqual([now.total, now.since_total], [before + 500, 500])
  await put(db, [u(S(2), { new_tokens: 100 })])
  now = await usageOf(db)
  assert.deepEqual([now.total, now.since_total], [before - 900, 0])
  await put(db, [u(S(2), { new_tokens: 400 })])
  assert.equal((await usageOf(db)).since_total, 300)
  await windows(db, 3, 5)
  now = await usageOf(db)
  assert.deepEqual([now.total, now.since_total], [before - 600 + 3 * 1200, 300 + 3 * 1200])
})

test('實跑：升級前按過起算、之後清掉過舊對話的夥伴，套上之後起算後的量不變、「全部」把清掉的加回來', { skip }, async () => {
  const db = await bootOld()
  await window1(db, 1)
  await seed(db, P(1), 'old', 49, 3)
  await put(db, [u(S(1))])
  assert.equal((await reset(db)).ok, true)
  await windows(db, 2, 4)
  const old = await usageOf(db)
  assert.deepEqual([old.total, old.since_total], [50 * 1200, 3 * 1200])
  await db.exec(mig)
  const now = await usageOf(db)
  assert.deepEqual([now.total, now.since_total], [53 * 1200, 3 * 1200])
})

test('實跑：指定接班併掉一位清過舊對話的夥伴，兩邊的量都留著，兩邊重複的那一段只算一次', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ name: '前任', session_id: S(1), partner_id: P(1) }], PC2)
  await db.query(`delete from relay.roster where node = $1`, [PC2])
  await seed(db, P(1), 'old', 2, 3)
  await put(db, [u(S(1))], PC2)
  await sync(db, [{ name: '新人', session_id: S(2), partner_id: P(2) }])
  await seed(db, P(2), 'new', 52, 40)
  await db.query(`insert into relay.partner_sessions(partner_id, session_id, started_at, ended_at, usage_new, usage_out, usage_at, usage_node)
    select $1, session_id, started_at, ended_at, usage_new, usage_out, usage_at, usage_node from relay.partner_sessions where partner_id = $2 and session_id = $3`,
  [P(2), P(1), 'old-0001-aaaa'])
  await put(db, [u(S(2))])
  await db.query(`delete from relay.partner_sessions where partner_id = $1 and session_id in ('new-0001-aaaa', 'new-0002-aaaa')`, [P(2)])
  const p1 = (await usageOf(db, P(1))).total
  const p2 = (await usageOf(db, P(2))).total
  assert.deepEqual([p1, p2], [3 * 1200, 54 * 1200])
  const firstNew = (await usageOf(db, P(2))).first_at
  assert.deepEqual(await one(db, `public.asn_relay_partner_succeed($1, $2, $3, $4, $5)`, [U1, PC, P(1), PC, '新人']), { ok: true, partner_id: P(1) })
  assert.equal(await sessions(db, P(1)), 50)
  const now = await usageOf(db)
  assert.equal(now.total, p1 + p2 - 1200)
  assert.equal(now.first_at, firstNew)
})

test('實跑：回復檔套得上、換回舊行為，再套一次也可以', { skip }, async () => {
  const db = await boot()
  await window1(db, 1)
  await seed(db, P(1), 'old', 52, 3)
  await put(db, [u(S(1))])
  await window1(db, 2)
  await put(db, [u(S(2))])
  assert.equal((await usageOf(db)).total, 54 * 1200)
  await db.exec(down)
  assert.equal((await usageOf(db)).total, 50 * 1200)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name = 'usage_pruned_first_at'`))[0].c, 0)
  await db.exec(mig)
  await db.exec(mig)
  assert.equal((await usageOf(db)).total, 54 * 1200)
})
