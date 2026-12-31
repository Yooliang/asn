import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { PID, fid } from '../fake-relay.mjs'

const codexRow = { kind: 'process', name: '小牧', engine: 'codex', pid: 11, status: 'running', by_asn: false, cwd: '/work', session_id: 's', live: true, partner_id: PID('P', 'codex') }
const known = key => ({ name: '小牧', engine: key, partner_id: PID('P', key) })
const friend = key => ({ id: fid('P', key), node: 'P', agent: '小牧', nick: '小牧', engine: key, status: 'offline', partnerId: PID('P', key) })

async function seen(rows) {
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows, known: ['codex', 'claude'].map(known) }) }, getFriends: () => ['codex', 'claude'].map(friend), getSelfNode: () => 'P',
    getOpsCtx: () => ({ signedIn: true, loaded: true, machines: { P: { online: true, launcher: { profiles: [] } } } }),
    setTimer: () => 1, clearTimer: () => {}, log: () => {},
  })
  tm.open(); await waitFor(() => tm.view().loaded)
  const view = tm.view()
  tm.close()
  return view
}

test('#9216 Codex 夥伴開著、同名的 Claude 關著：Codex 寫名字，Claude 照樣列在下面叫得醒', async () => {
  const view = await seen([codexRow])
  assert.deepEqual(view.rows.map(r => [r.name, r.engine, r.pid, r.canStop, r.viewOnly]), [['小牧', 'Codex', '11', false, true]])
  assert.deepEqual(view.known.map(k => [k.who, k.canWake]), [[PID('P', 'claude'), true]])
})

test('#9216 查不到是哪一位的 Codex：照舊寫編號，下面兩位都還在', async () => {
  const { partner_id, ...unnamed } = codexRow
  const view = await seen([{ ...unnamed, name: 'codex #11', session_id: null }])
  assert.deepEqual(view.rows.map(r => r.name), ['codex #11'])
  assert.deepEqual(view.known.map(k => k.who), [PID('P', 'codex'), PID('P', 'claude')])
})
