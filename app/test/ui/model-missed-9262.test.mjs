import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createModelMissedPoller } from '../../ui/lib/partner/model-missed.mjs'

const PID = 'p_0000000000000000000a'
const ROW = { key: 'k1', partner_id: PID, wanted: 'm-new', used: 'm-old' }

const desk = rows => {
  const calls = []
  return { calls, fetch: async done => { calls.push(done ?? null); if (done) rows = rows.filter(r => r.key !== done); return rows } }
}

const coreWith = async members => {
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }) }, store: { load: async () => null, save: async () => {} }, selfNode: 'A', windowName: 'w' })
  await core.refreshRoster()
  return core
}
const mine = [{ id: 'A', agents: [{ name: '小雙', partner_id: PID, status: 'idle', engine: 'gemini' }] }]
const lines = core => core.logOf(`A/${PID}`).filter(m => m.k === 'sys')

test('#9262 寫進那位夥伴的對話，是一般提示，說完就告訴電腦端', async () => {
  const core = await coreWith(mine), d = desk([ROW])
  const p = createModelMissedPoller({ fetch: d.fetch, node: 'A', say: e => core.addBarRecord(e.friendId, e.text, e.rid) })
  await p.tick(); await p.tick()
  assert.deepEqual(lines(core).map(m => [m.text, m.event]), [['原本選的 m-new 沒起來，這次用 m-old', undefined]])
  assert.deepEqual(d.calls, [null, 'k1', null])
})

test('#9262 夥伴還不在名單上：先不收下，名單到了再寫', async () => {
  const core = await coreWith([]), d = desk([ROW])
  const p = createModelMissedPoller({ fetch: d.fetch, node: 'A', say: e => core.addBarRecord(e.friendId, e.text, e.rid) })
  await p.tick()
  assert.deepEqual(d.calls, [null])
  core.transport.list = async () => ({ members: mine })
  await core.refreshRoster(); await p.tick()
  assert.equal(lines(core).length, 1)
  assert.deepEqual(d.calls, [null, null, 'k1'])
})

test('#9262 電腦端沒收到「說過了」：同一句不會出現兩次', async () => {
  const core = await coreWith(mine)
  const p = createModelMissedPoller({ fetch: async done => { if (done) throw new Error('busy'); return [ROW] }, node: 'A', say: e => core.addBarRecord(e.friendId, e.text, e.rid) })
  await p.tick(); await p.tick()
  assert.equal(lines(core).length, 1)
})

test('#9262 不知道這次用哪個，就說預設的型號', async () => {
  const core = await coreWith(mine), d = desk([{ ...ROW, used: '' }])
  await createModelMissedPoller({ fetch: d.fetch, node: 'A', say: e => core.addBarRecord(e.friendId, e.text, e.rid) }).tick()
  assert.deepEqual(lines(core).map(m => m.text), ['原本選的 m-new 沒起來，這次用預設的型號'])
})

test('#9262 一開始就看一次，之後固定間隔；同樣的錯只記一次', async () => {
  const log = []
  let every = 0
  const p = createModelMissedPoller({ fetch: async () => { throw new Error('gone') }, node: 'A', say: () => true, log: l => log.push(l), setTimer: (f, ms) => { every = ms } })
  p.start(); await p.tick(); await p.tick()
  assert.deepEqual([every, log], [15_000, ['missed models: gone']])
})
