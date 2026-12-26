import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { rpcCalls } from '../tools/rpc-calls.mjs'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function functions() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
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
    if (all.some(f => !f.ok)) out.push(`${at} ${fn}：後台沒有權限執行`)
    for (const given of args ?? []) {
      const fit = all.filter(f => given.every(k => f.takes.includes(k)) && f.needs.every(k => given.includes(k))).length
      if (fit !== 1) out.push(`${at} ${fn}(${given.join(', ')})：${fit ? '對得上不只一支' : '參數對不上'}，資料庫是 ${all.map(f => `(${f.takes.join(', ')})`).join('、')}`)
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

test('後台每一個呼叫，資料庫都剛好有一支函式接得住，而且有權限', { skip }, async () => {
  const have = await functions(), calls = rpcCalls()
  assert.ok(calls.length > 200, `只讀到 ${calls.length} 個呼叫`)
  const unread = calls.filter(c => !c.args)
  assert.ok(unread.length < 25, `看不懂參數的呼叫太多：\n${unread.map(c => `${c.at} ${c.fn}`).join('\n')}`)
  assert.deepEqual(problems(calls, have), [])

  const line = (fn, args) => problems(read(`db.rpc("${fn}", { ${args} })`), have)
  assert.deepEqual(line('asn_relay_room_list', 'p_nodes: 1').map(x => x.includes('參數對不上')), [true])
  assert.deepEqual(line('asn_relay_no_such', '').map(x => x.includes('資料庫沒有這支函式')), [true])
})
