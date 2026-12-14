// 震動那一行改走對話尾端記錄的固定出口（barRecordEntry）以後，三個建立點寫出來的列要跟改之前一模一樣：
// 欄位只有 k／nudge／mine／rid／text／t，沒有多、沒有少；文字照舊；去重用的 rid 還在。
// 這份快照是改之前先對著舊程式寫、跑綠的，改完再跑一次。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { cleanRow, entriesOf } from '../../ui/lib/chat/history.mjs'
import { nudgeBody } from '../../ui/lib/chat/text.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore, relayApi } from '../helpers.mjs'

const NAME = 'T-ASN'
const FID = fid('W', 'W-政策')
const T1 = '2026-10-22T08:01:00Z'
const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]
const noT = ({ t, ...rest }) => { assert.equal(Number.isFinite(t), true, '有時間'); return rest }
const keys = e => Object.keys(e).sort()

test('建立點一（history.mjs，由後台記錄重建）：對方的震動與自己的震動，欄位與文字不變', () => {
  const them = entriesOf(cleanRow({ id: U(1), dir: 'them', body: nudgeBody('小文'), created_at: T1 }), '小文')
  assert.equal(them.length, 1)
  assert.deepStrictEqual(them[0], { k: 'sys', nudge: true, rid: U(1), text: '小文 傳送了一個震動。', t: Date.parse(T1) })
  assert.deepEqual(keys(them[0]), ['k', 'nudge', 'rid', 't', 'text'])
  const mine = entriesOf(cleanRow({ id: U(2), dir: 'me', body: nudgeBody('擁有者'), created_at: T1 }), '小文')
  assert.equal(mine.length, 1)
  assert.deepStrictEqual(mine[0], { k: 'sys', nudge: true, mine: true, rid: U(2), text: '你已傳送震動。', t: Date.parse(T1) })
  assert.deepEqual(keys(mine[0]), ['k', 'mine', 'nudge', 'rid', 't', 'text'])
})

test('建立點一：扇出回信用群組 id 當 rid（去重靠它）', () => {
  const e = entriesOf(cleanRow({ id: U(3), fanout_id: U(500), dir: 'them', body: nudgeBody('小文'), created_at: T1 }), '小文')
  assert.equal(e[0].rid, U(500))
})

async function setup() {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const base = httpTransport(relay.url, NAME)
  const api = relayApi(relay.url)
  const transport = { ...base, history: (node, agent, partner_id) => api('chat_history', { method: 'POST', body: { node, agent, partner_id } }) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  return { relay, core }
}

test('建立點二（core 收到震動）：欄位、文字、rid 不變；對方暱稱先經 plain 處理', async () => {
  const { relay, core } = await setup()
  await core.start()
  relay.mail(1, { to_agent: NAME, from_node: 'W', from_agent: 'W-政策', created_at: T1, body: nudgeBody('W-政策') })
  await core.pull()
  const e = core.logOf(FID).filter(m => m.nudge)
  assert.equal(e.length, 1)
  assert.deepStrictEqual(e[0], { k: 'sys', nudge: true, rid: U(1), text: 'W-政策 傳送了一個震動。', t: Date.parse(T1) })
  assert.equal(core.logOf(FID).some(m => m.unread === true), false)
  await core.stop(); await relay.close()
})

test('建立點三（core 自己傳震動）：欄位、文字不變；有信件 id 才帶 rid', async () => {
  const { relay, core } = await setup()
  await core.start()
  assert.equal((await core.nudge(FID)).ok, true)
  const e = core.logOf(FID).filter(m => m.nudge)
  assert.equal(e.length, 1)
  const { rid, ...rest } = noT(e[0])
  assert.deepStrictEqual(rest, { k: 'sys', nudge: true, mine: true, text: '你已傳送震動。' })
  assert.ok(rid === undefined || typeof rid === 'string', 'rid 有就是字串、沒有就不放這個欄位')
  assert.equal(Object.hasOwn(e[0], 'rid'), rid !== undefined)
  // 傳輸層沒回信件 id 時：不放 rid 這個欄位
  await core.stop(); await relay.close()
  const { relay: r2, core: c2 } = await setup()
  await c2.start()
  const real = c2.transport.send
  c2.transport.send = async p => { await real(p); return {} }
  await c2.nudge(FID)
  const e2 = c2.logOf(FID).filter(m => m.nudge)
  assert.equal(Object.hasOwn(e2[0], 'rid'), false, '沒有信件 id 就沒有 rid 欄位')
  assert.deepEqual(keys(e2[0]), ['k', 'mine', 'nudge', 't', 'text'])
  await c2.stop(); await r2.close()
})
