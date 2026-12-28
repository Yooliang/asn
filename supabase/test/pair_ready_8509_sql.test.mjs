import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { makeRelayApi } from '../../app/ui/lib/core/tauri.mjs'
import { createDmState, withPairs } from '../../app/ui/lib/chat/pair-transport.mjs'
import { MUST_HAVE } from '../../app/ui/lib/web/action-retry.mjs'
import { migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { compatWorlds, PC_WIN, PHONE_WIN } from './_dm_world.mjs'
import { all, one, U1, PHN, PC, W1, P1, ME, AI1 } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const FILE = '20261227580000_pair_delivered_real.sql'

async function phone(w, { node = PHN, win = PHONE_WIN, on = true } = {}) {
  const st = { sent: [], lose: null, token: true, signed: true }
  const hit = async (action, body) => {
    st.sent.push(action)
    const r = await w.e.call(node, st.token && st.signed ? U1 : null, action, body)
    if (r.status !== 200) throw new Error(`${action} HTTP ${r.status} ${r.body?.error ?? ''}`)
    if (st.lose === action) { st.lose = null; throw new Error(`${action} 連線失敗：逾時`) }
    const [key] = MUST_HAVE[action] ?? []
    if (action === 'room_post' && !(Number.isInteger(r.body[key]) && r.body[key] >= 0)) throw new Error('連線失敗：收到的不是 ASN 的回應')
    return r.body
  }
  const api = makeRelayApi((cmd, a) => {
    if (cmd === 'relay_rooms') return hit('room_list')
    if (cmd === 'relay_send') return hit('send', { ...a.payload, from_agent: win, as_person: st.token })
    if (!st.token) return Promise.reject(Object.assign(new Error('尚未登入，無法使用兩人對話'), { code: 'auth:signed_out' }))
    return hit(a.action, a.body)
  })
  const dm = createDmState(), t = withPairs(api, { dm })
  if (on) dm.note(await api.rooms())
  st.sent.length = 0
  return Object.assign(st, { dm, t, api, say: (body, client_id = randomUUID(), to = {}) => t.send({ to_node: W1, to_agent: 'p01', body, expects_reply: false, client_id, ...to }) })
}
const got = async w => (await w.w1.pull()).map(m => m.body)

test('#8509 還走舊路時寄到了但回應沒回來，換到新路再按一次：只有一則，而且算寄出', { skip }, async () => {
  for (const on of [true, false]) {
    const w = await world({ on }), a = await phone(w, { on: false }), id = randomUUID()
    a.lose = 'send'
    await assert.rejects(a.say('報表', id), /逾時/)
    if (!on) await w.turn(true)
    a.dm.note(await a.api.rooms())
    a.sent.length = 0
    const r = await a.say('報表', id)
    assert.deepEqual([a.sent, await got(w)], [['pair_open', 'room_post'], ['報表']])
    assert.equal((await w.phone.status([r.id])).length, 1)
  }
})

test('#8509 開關關回去、畫面還沒重拿群組列表：退回舊路寄出，下一則直接走舊路', { skip }, async () => {
  const w = await world(), a = await phone(w)
  await w.turn(false)
  await a.say('一')
  assert.equal(a.dm.on, false)
  await a.say('二')
  assert.deepEqual([a.sent, await got(w)], [['pair_open', 'send', 'send'], ['一', '二']])
})

test('#8509 新路寄到了但回應沒回來，開關這時關掉，再按一次：認得出是同一則', { skip }, async () => {
  const w = await world(), a = await phone(w), id = randomUUID()
  a.lose = 'room_post'
  await assert.rejects(a.say('只能一則', id), /逾時/)
  await w.turn(false)
  await a.say('只能一則', id)
  assert.equal(a.sent.at(-1), 'send')
  assert.equal((await w.letters()).length, 1)
  assert.equal(await w.stored(), 0)
})

test('#8509 開好對話、還沒寄出時開關關掉：退回舊路寄出', { skip }, async () => {
  const w = await world(), a = await phone(w), pair = a.api.pair
  a.t = withPairs({ ...a.api, pair: async (action, body) => { const r = await pair(action, body); if (action === 'pair_open') await w.turn(false); return r } }, { dm: a.dm })
  await a.t.send({ to_node: W1, to_agent: 'p01', body: '夾在中間', expects_reply: false, client_id: randomUUID() })
  assert.deepEqual([a.sent, a.dm.on, await got(w)], [['pair_open', 'room_post', 'send'], false, ['夾在中間']])
})

test('#8509 開關開著：沒有編號的視窗照舊寄得到；真的不在的那台，由舊路說原因', { skip }, async () => {
  const w = await world(), a = await phone(w)
  await a.say('給沒登記的視窗', undefined, { to_agent: '沒登記的' })
  assert.deepEqual([a.sent, await got(w)], [['pair_open', 'send'], ['給沒登記的視窗']])
  a.dm.note(await a.api.rooms())
  const old = await phone(w, { on: false })
  const said = s => s.say('給不在的', undefined, { to_node: 'gone000' }).then(() => null, e => e.message)
  const why = await said(old)
  assert.match(why, /^send HTTP 4/)
  assert.equal(await said(a), why)
})

test('#8509 開關開著、拿不到登入憑證：照設計 2.3 節用視窗名義走舊路，開關的狀態不動', { skip }, async () => {
  const w = await world(), a = await phone(w)
  a.token = false
  await a.say('沒有憑證')
  assert.deepEqual([a.sent, a.dm.on], [['send'], true])
  const [m] = await w.w1.pull()
  assert.deepEqual([m.body, m.from_agent], ['沒有憑證', PHONE_WIN])
})

test('#8509 後台不認這次的登入憑證：不拿設備的名義另開一段對話', { skip }, async () => {
  const w = await world()
  await one(w.db, `update relay.nodes set role = 'member' where id = '${PC}' returning id`)
  for (const x of [{}, { node: PC, win: PC_WIN }]) {
    const a = await phone(w, x)
    a.signed = false
    await a.say('憑證沒過')
    assert.deepEqual([a.sent, a.dm.on], [['pair_open', 'send'], true])
  }
  assert.deepEqual(await got(w), ['憑證沒過', '憑證沒過'])
  assert.deepEqual((await w.letters()).map(m => m.from_identity).filter(i => i === `n:${PC}` || i === `n:${PHN}`), [])
})

const migrate = async w => { let next = null; do next = (await one(w.db, 'select relay.dm_migrate_step($1, $2, 90, 200)', [U1, next])).next; while (next) }
const cursorOf = (w, who = AI1) => one(w.db, `select jsonb_build_object('d', delivered_seq, 'a', acked_seq, 'ahead', acked_ahead) from relay.room_cursors where identity = $1`, [who])
const FIVE = [
  ['搬信：夥伴沒拿到的那封，不會因為夥伴自己後來寄了信就變成已送達', async w => {
    const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
    const { id } = await w.ok(w.phone.send(W1, 'p01', '還沒拿到', { expects_reply: true }))
    await w.ai1.send(PHN, alias, '我先說一句', { expects_reply: false })
    await migrate(w)
    await w.turn(true)
    const state = async () => { const [s] = await w.phone.status([id]); return [!!s.delivered_at, !!s.acked_at] }
    const before = await state(), cursor = await cursorOf(w)
    const waiting = (await w.ai1.peek()).messages.map(m => m.body)
    await w.ai1.ack((await w.ai1.recv()).map(m => m.id))
    return [before, cursor, waiting, await state(), await cursorOf(w)]
  }, [[false, false], { a: 0, d: 0, ahead: '{}' }, ['還沒拿到'], [true, true], { a: 2, d: 2, ahead: '{}' }]],
  ['補搬更早的信要重排編號時，夥伴自己寄的不算它拿過', async w => {
    const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
    const { id } = await w.ok(w.phone.send(W1, 'p01', '先寄的', { expects_reply: false }))
    await w.ai1.send(PHN, alias, '後寄的', { expects_reply: false })
    await w.db.query(`update relay.messages set created_at = created_at - interval '1 hour' where id = $1`, [id])
    await w.db.query(`create table hold as select * from relay.messages where id = $1`, [id])
    await w.db.query('delete from relay.messages where id = $1', [id])
    await migrate(w)
    await w.db.exec('insert into relay.messages select * from hold')
    await migrate(w)
    return [(await w.letters()).map(m => m.body), await cursorOf(w)]
  }, [['先寄的', '後寄的'], { a: 0, d: 0, ahead: '{}' }]],
  ['夥伴補上編號、兩段對話併成一段時，夥伴自己寄的不算它拿過', async w => {
    const alias = await one(w.db, `select public.asn_person_alias('${U1}')`), LOOSE = 'n:wrk9b2/loose', loose = w.cli(W1, 'loose')
    await w.phone.send(W1, 'p01', '還沒拿到', { expects_reply: false })
    assert.equal((await loose.send(PHN, alias, '沒編號時說的', { expects_reply: false })).status, 200)
    await migrate(w)
    assert.deepEqual(await cursorOf(w, LOOSE), { a: 1, d: 1, ahead: '{}' })
    await one(w.db, 'select relay.pair_reident($1, $2)', [LOOSE, AI1])
    return [(await w.letters()).map(m => m.body), await cursorOf(w)]
  }, [['還沒拿到', '沒編號時說的'], { a: 0, d: 0, ahead: '{}' }]],
  ['搬信時真的跳著收下的照舊算送達', async w => {
    const { room } = await w.rpc('asn_relay_pair_open', { p_node: PHN, p_label: null, p_signed_user: U1, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
    await w.tail({ room, from: ME, node: PHN, label: null, count: 3 })
    await w.tail({ room, from: AI1, node: W1, label: 'p01', count: 1 })
    await w.db.query(`select relay.dm_import_cursor($1, $2, $3, '{[2,3),[4,5)}', null, null, null)`, [room, AI1, W1])
    return cursorOf(w)
  }, { a: 0, d: 2, ahead: '{[2,3)}' }, true],
]
for (const [what, run, want, on = false] of FIVE) {
  test(`#8509 ${what}`, { skip }, async () => assert.deepEqual(await run(await world({ on })), want))
}

test('#8509 資料庫更新：重跑一次不壞、不動資料；退回去就是上一版', { skip }, async () => {
  const w = await world({ on: false })
  const fns = () => all(w.db, `select p.oid::regprocedure::text as sig, p.prosrc, p.proacl::text from pg_proc p where p.pronamespace = 'relay'::regnamespace and p.proname in ('dm_import_cursor', 'dm_resequence', 'pair_reident', 'pair_done_seen') order by 1`)
  const now = await fns()
  await w.db.exec(runnable(readMigration(FILE)))
  assert.deepEqual(await fns(), now)
  await w.db.exec(runnable(readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)))
  const back = await fns()
  assert.equal(now.length, 4)
  assert.deepEqual(back.map(f => [f.sig, f.proacl]), now.filter(f => !f.sig.includes('pair_done_seen')).map(f => [f.sig, f.proacl]))
  const before = migrationFiles().filter(f => f < FILE).map(readMigration).join('\n')
  for (const f of back) assert.ok(before.includes(f.prosrc) && !now.some(n => n.prosrc === f.prosrc), f.sig)
  assert.doesNotMatch(readMigration(FILE), /\b(drop|truncate|alter table)\b/i)
})
