import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { HASH, HASH2, OTHER, OTHER_PH, PC, PH, U1, U2, create, decide, files, launch, list, read, ready, rd, rpc, skip } from './_perm_ask_boot.mjs'
import fs from 'node:fs'

const F = '20261231921000_perm_req_marks.sql'
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const mig = read(F)
const MARKS = { typed: [{ n: 3, label: 'Type your answer here' }], tells: [2] }
const put = (db, id, o = {}) => rpc(db, 'asn_relay_perm_req_marks', { p_node: o.node ?? PC, p_id: id, p_hash: o.hash ?? HASH, p_marks: JSON.stringify(o.marks ?? MARKS) })
const stored = async (db, id) => (await db.query('select status, marks from relay.perm_requests where id = $1', [id])).rows[0]

closeAtEnd()

const open = async () => {
  const db = await ready({ upTo: () => true })
  const { id } = await create(db, { launch: await launch(db, PC), kind: 'window' })
  return { db, id }
}

test('#6449 靜態：版本號沒撞、包在交易裡、沒有註解、只給 service_role；清單只多這兩欄，回復檔回到上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const body = sql => { const s = sql.indexOf('create or replace function public.asn_relay_perm_req_list('); return sql.slice(s, sql.indexOf('$function$;', s)) }
  const prev = read(files.filter(f => f < F && read(f).includes('create or replace function public.asn_relay_perm_req_list(')).at(-1))
  assert.equal(body(down), body(prev))
  assert.equal(body(mig).replace(/\n {6}\|\| case when r\.marks is null then '\{\}'::jsonb else jsonb_build_object\('options_typed', r\.marks->'typed', 'tells_after', r\.marks->'tells'\) end/, ''), body(prev))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|grant [^;]*to (anon|authenticated|public)/)
  }
})

test('#6449 沒標的框清單照舊；標了以後，手機的清單多出要打字的那一項和按完要接著說的那一項', { skip }, async () => {
  const { db, id } = await open()
  assert.deepEqual(Object.keys((await list(db)).requests[0]).filter(k => ['options_typed', 'tells_after'].includes(k)), [])
  assert.deepEqual(await put(db, id), { ok: true })
  const [row] = (await list(db)).requests
  assert.deepEqual([row.id, row.options_typed, row.tells_after], [id, MARKS.typed, MARKS.tells])
  assert.equal(row.body_hash, HASH, '補標記不動框的雜湊，手機照樣答得出去')
  assert.equal((await decide(db, id)).status, 'decided')
})

test('#6449 只有那台電腦標得了，內容對不上、已經有人選了、格式不對都不收', { skip }, async () => {
  const { db, id } = await open()
  assert.equal((await put(db, id, { node: OTHER })).error, 'not_found')
  assert.equal((await put(db, id, { node: PH })).error, 'not_found')
  assert.equal((await put(db, id, { hash: HASH2 })).error, 'not_found')
  for (const marks of [[], 'x', 1, { typed: '長'.repeat(4000) }]) assert.equal((await put(db, id, { marks })).error, 'bad_request', JSON.stringify(marks).slice(0, 20))
  assert.equal((await stored(db, id)).marks, null)
  const changed = async sql => { await db.exec(`begin; update relay.perm_requests set ${sql}`); const r = await put(db, id); await db.exec('rollback'); return r.error }
  assert.equal(await changed("expires_at = now() - interval '1 second'"), 'not_found', '過期的')
  assert.equal(await changed(`ask_kind = 'login_code', login_url = 'https://claude.ai/oauth/authorize?code=true', req_pub = '${'A'.repeat(43)}'`), 'not_found', '貼授權碼的框沒有選項')
  await decide(db, id)
  assert.equal((await put(db, id)).error, 'not_found')
  assert.deepEqual((await list(db, OTHER_PH, U2)).requests, [])
})

test('#6449 選完、撤回、過期之後，標記跟著框的內容一起清掉', { skip }, async () => {
  const ends = {
    decided: (db, id) => decide(db, id),
    cancelled: (db, id) => rpc(db, 'asn_relay_perm_req_result', { p_node: PC, p_id: id, p_status: 'cancelled', p_detail: '' }),
    expired: async db => { await db.exec("update relay.perm_requests set expires_at = now() - interval '1 second'"); await list(db, PH, U1) },
  }
  for (const [status, end] of Object.entries(ends)) {
    const { db, id } = await open()
    await put(db, id)
    await end(db, id)
    assert.deepEqual(await stored(db, id), { status, marks: null })
  }
})

test('#6449 權限：一般登入的人叫不到；回復檔跑得過，還在等的框留著', { skip }, async () => {
  const { db, id } = await open()
  await put(db, id)
  for (const [role, want] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
    const { rows } = await db.query("select has_function_privilege($1, 'public.asn_relay_perm_req_marks(text, uuid, text, jsonb)', 'execute') ok", [role])
    assert.equal(rows[0].ok, want, role)
  }
  await db.exec(down)
  const [row] = (await list(db)).requests
  assert.deepEqual([row.id, 'options_typed' in row], [id, false])
  await db.exec(mig)
  assert.deepEqual(await put(db, id), { ok: true })
})
