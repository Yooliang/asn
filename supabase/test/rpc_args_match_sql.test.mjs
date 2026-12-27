import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { rpcCalls } from '../tools/rpc-calls.mjs'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function functions(extra = '') {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(extra)
  const { rows } = await db.query(`select proname as fn, coalesce(proargnames, '{}') as names, proargmodes::text[] as modes, pronargdefaults as defaults,
    has_function_privilege('service_role', p.oid, 'execute') as ok from pg_proc p where pronamespace = 'public'::regnamespace and prokind = 'f'`)
  return Map.groupBy(rows.map(r => {
    const takes = r.modes ? r.names.filter((_, i) => ['i', 'b', 'v'].includes(r.modes[i])) : r.names
    return { fn: r.fn, takes, needs: takes.slice(0, takes.length - r.defaults), ok: r.ok }
  }), r => r.fn)
}

function problems(calls, have) {
  const out = []
  for (const { fn, at, args } of calls) {
    const all = have.get(fn)
    if (!all) { out.push(`${at} ${fn}：資料庫沒有這支函式`); continue }
    const wants = `資料庫是 ${all.map(f => `(${f.takes.join(', ')})`).join('、')}`
    if (all.some(f => !f.ok)) out.push(`${at} ${fn}：後台沒有權限執行，${wants}`)
    for (const given of args ?? []) {
      const fit = all.filter(f => given.every(k => f.takes.includes(k)) && f.needs.every(k => given.includes(k))).length
      if (fit !== 1) out.push(`${at} ${fn}(${given.join(', ')})：${fit ? '對得上不只一支' : '參數對不上'}，${wants}`)
    }
  }
  return out
}

const read = body => rpcCalls([['x.ts', body]])

test('讀得懂後台呼叫資料庫的寫法', () => {
  assert.deepEqual(read('await deps.rpc("asn_a", { p_a: 1, p_b })')[0].args, [['p_a', 'p_b']])
  assert.deepEqual(read('call(deps, "asn_a", { p_a: f(x, { y: 1 }), ...(b ? { p_b: b } : {}) })')[0].args, [['p_a', 'p_b'], ['p_a']])
  assert.deepEqual(read('const who = b ? { p_a: 1, p_b: 2 } : { p_a: 1 };\ncall(deps, "asn_a", who)')[0].args, [['p_a', 'p_b'], ['p_a']])
  assert.deepEqual(read('const base = { p_a: 1 };\ncall(deps, "asn_a", { ...base, ...(b && { p_b: "x, y" }) })')[0].args, [['p_a'], ['p_a', 'p_b']])
  assert.deepEqual(read('db.rpc("asn_a")')[0].args, [[]])
  assert.equal(read('db.rpc("asn_a", args)')[0].args, null)
  assert.equal(read('function a() { const args = { p_a: 1 }; }\nfunction b(args) { return db.rpc("asn_a", args) }')[0].args, null)
  assert.deepEqual(read('console.error("asn_a", error)\n// db.rpc("asn_b", {})'), [])
})

test('參數不是直接寫在呼叫裡，也讀得出來', () => {
  const same = (body, want) => assert.deepEqual(read(body).map(c => c.args && c.args.map(a => a.join()).sort()), want)
  same('function f(x) { let a; if (x) { a = { p_a: 1 } } else { a = { p_b: 1 } }\n db.rpc("asn_a", { ...a, p_c: 1 }) }', [['p_a,p_c', 'p_b,p_c']])
  same('const a = x\n  ? { p_a: 1 }\n  : {};\nif (y) a.p_b = 1;\ndb.rpc("asn_a", a)', [['', 'p_a', 'p_a,p_b', 'p_b']])
  same('const a = { p_a: 1 };\nif (y) Object.assign(a, { p_b: 1, p_c: 1 });\ndb.rpc("asn_a", a)', [['p_a', 'p_a,p_b,p_c']])
  same('const a = { p_a: 1, p_b: 1 };\nconst { p_b: _b, ...rest } = a;\ndb.rpc("asn_a", rest)', [['p_a']])
  same('const args = (x: X): Record<string, unknown> => ({ p_a: x });\nfunction more(x) { if (!x) return {}; return { p_b: x }; }\ndb.rpc("asn_a", { ...args(1), ...more(2) })', [['p_a', 'p_a,p_b']])
  same('async function send(rpc, a: Record<string, unknown>) { return await rpc("asn_a", a) }\nsend(rpc, { p_a: 1 });\nsend(rpc, { p_b: 1 })', [['p_a', 'p_b']])
  same('async function send(rpc, a) { if (a.p_v === true) { await rpc("asn_v", a) } }\nsend(rpc, { p_a: 1, ...(v ? { p_v: true } : {}) })', [['p_a,p_v']])
  same('function send(rpc, a) { return rpc("asn_a", a) }\nqueue(send)', [null])
  same('const a = { p_a: 1 };\na[key] = 1;\ndb.rpc("asn_a", a)', [null])
  same('for (const a of list) { db.rpc("asn_a", a) }', [null])

  const two = rpcCalls([['a/x.ts', 'export function send(rpc, a) { return rpc("asn_a", a) }'], ['b/y.ts', 'import { send as go } from "../a/x.ts";\ngo(rpc, { p_a: 1 })']])
  assert.deepEqual(two.map(c => [c.at, c.args]), [['a/x.ts:1', [['p_a']]]])
})

test('函式名不是直接寫在呼叫裡，也讀得出來；讀不出來的不會漏掉', () => {
  const same = (body, want) => assert.deepEqual(read(body).map(c => [c.fn, c.args && c.args.map(a => a.join())]), want)
  same('const FN = "asn_a";\ndb.rpc(FN, { p_a: 1 })', [['asn_a', ['p_a']]])
  same('call(deps, b ? "asn_b" : "asn_a", { p_a: 1, ...(b ? { p_b: 1 } : {}) })', [['asn_b', ['p_a,p_b', 'p_a']], ['asn_a', ['p_a,p_b', 'p_a']]])
  same('const b = x;\ncall(deps, b ? "asn_b" : "asn_a", { p_a: 1, ...(b ? { p_b: 1 } : {}) })', [['asn_b', ['p_a,p_b']], ['asn_a', ['p_a']]])
  same('const FN = { x: "asn_x", y: "asn_y" };\nconst KEY = { x: "p_x", y: "p_y" };\nfunction go(which) { return db.rpc(FN[which], { p_a: 1, [KEY[which]]: 2 }) }', [['asn_x', ['p_a,p_x']], ['asn_y', ['p_a,p_y']]])
  same('const TO = { asn_a: "asn_b" };\nconst signed = (rpc) => (fn: string, args) => { const to = TO[fn]; return to ? rpc(to, { ...args, p_s: 1 }) : rpc(fn, args) };\ndb.rpc("asn_a", { p_a: 1 })', [['asn_a', ['p_a']], ['asn_b', ['p_a,p_s']]])
  same('const run = (fn: string, args) => db.rpc(fn, args);\nrun("asn_a", { p_a: 1 })', [['asn_a', ['p_a']]])
  same('const run = (fn: string, args) => db.rpc(fn, { ...args, p_x: 1 });\nrun("asn_a", { p_a: 1 })', [['asn_a', ['p_a']], ['（讀不出是哪一支）', null]])
  same('db.rpc(pick(), { p_a: 1 })', [['（讀不出是哪一支）', null]])
})

test('後台每一個呼叫，資料庫都剛好有一支函式接得住，而且有權限', { skip }, async () => {
  const have = await functions(), calls = rpcCalls()
  assert.ok(calls.length > 200, `只讀到 ${calls.length} 個呼叫`)
  assert.deepEqual(calls.filter(c => !c.args).map(c => `${c.at} ${c.fn}`), [], '這些呼叫看不出帶哪些參數，沒辦法跟資料庫對：換成 rpc-calls.mjs 讀得懂的寫法，或讓它讀得懂')
  assert.deepEqual(problems(calls, have), [])
})

test('四種對不上都會紅，寫出是哪個檔第幾行、資料庫要的是哪些參數', { skip }, async () => {
  const have = await functions(`
    create function public.asn_sample_two(p_a int, p_b int default 0) returns int language sql as 'select 1';
    create function public.asn_sample_two(p_a int, p_c text default '') returns int language sql as 'select 1';
    create function public.asn_sample_shut(p_a int, p_b int default 0) returns int language sql as 'select 1';
    grant execute on function public.asn_sample_two(int, int), public.asn_sample_two(int, text) to service_role;
    revoke all on function public.asn_sample_shut from public, anon, authenticated, service_role;`)
  const line = (fn, args) => problems(read(`const x = 1;\ndb.rpc("${fn}", { ${args} })`), have)
  assert.deepEqual(line('asn_sample_two', 'p_a: 1'), ['x.ts:2 asn_sample_two(p_a)：對得上不只一支，資料庫是 (p_a, p_b)、(p_a, p_c)'])
  assert.deepEqual(line('asn_sample_two', 'p_a: 1, p_c: 1'), [])
  assert.deepEqual(line('asn_sample_shut', 'p_a: 1'), ['x.ts:2 asn_sample_shut：後台沒有權限執行，資料庫是 (p_a, p_b)'])
  assert.deepEqual(line('asn_sample_two', 'p_b: 1'), ['x.ts:2 asn_sample_two(p_b)：參數對不上，資料庫是 (p_a, p_b)、(p_a, p_c)'])
  assert.deepEqual(line('asn_sample_none', 'p_a: 1'), ['x.ts:2 asn_sample_none：資料庫沒有這支函式'])
})
