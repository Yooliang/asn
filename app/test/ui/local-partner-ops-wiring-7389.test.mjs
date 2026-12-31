import test from 'node:test'
import assert from 'node:assert/strict'
import { PID, fid } from '../fake-relay.mjs'
import { createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { isLocalOp } from '../../ui/lib/partner/partner-ops.mjs'
import { createOpRunner } from '../../ui/lib/partner/partner-ops-ui.mjs'

const SELF = 'P'
const OFF = { signedIn: true, loaded: true, checking: false, machines: { [SELF]: { online: true, launcher: null } } }
const f = (agent, status) => ({ node: SELF, agent, engine: 'claude', status, id: fid(SELF, agent), partnerId: PID(SELF, agent) })
const row = { kind: 'claude', name: '小文', partner_id: PID(SELF, '小文'), engine: 'claude', pid: 100, memory_bytes: 1, started_ms: 1, status: 'idle', by_asn: true, cwd: '/w', live: true, term_id: null }
const setup = () => {
  const ran = []
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows: [row], known: [{ name: '小離', partner_id: PID(SELF, '小離'), engine: 'claude' }] }), partnerOpLocal: async () => ({ id: 'local-1' }) },
    getFriends: () => [f('小文', 'idle'), f('小離', 'offline')], getSelfNode: () => SELF, getOpsCtx: () => OFF,
    runOp: async (_api, who, op, _input, o) => { ran.push([who.agent, op, o.selfNode]); return { phase: 'done', text: '好了' } },
    setTimer: () => 1, clearTimer: () => {}, log: () => {},
  })
  return { tm, ran }
}

test('_7389_開關關著_工作管理員能停這台的視窗_走本機', async () => {
  const { tm, ran } = setup()
  tm.open(); await new Promise(r => setImmediate(r))
  const v = tm.view().rows[0]
  tm.ask(v.key)
  assert.ok(tm.state.confirm, '停止要按得下去')
  await tm.confirm()
  assert.deepEqual(ran, [['小文', 'close', SELF]])
})

test('_7389_開關關著_工作管理員能叫醒這台的夥伴_走本機', async () => {
  const { tm, ran } = setup()
  tm.open(); await new Promise(r => setImmediate(r))
  assert.equal(tm.view().known.find(k => k.who === PID(SELF, '小離')).canWake, true)
  await tm.wake(PID(SELF, '小離'))
  assert.deepEqual(ran, [['小離', 'resume', SELF]])
})

test('_7389_共用的送出器把本機節點帶給送出流程', async () => {
  let got
  const run = createOpRunner({ api: {}, state: { runs: {} }, selfNode: () => SELF, run: async (_a, _f, _o, _i, o) => { got = o.selfNode; return { phase: 'done', done: true, text: '' } } })
  await run.start(f('小文', 'idle'), 'close', {})
  assert.equal(got, SELF)
})

test('_7389_自己在終端機開的程序沒有代號_不走本機', () => {
  assert.equal(isLocalOp({ node: SELF, agent: 'grok #7001（前景）', engine: 'grok', kind: 'process' }, 'handover', { selfNode: SELF, localOps: true }), false)
})
