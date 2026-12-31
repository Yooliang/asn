import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { PID, fid } from '../fake-relay.mjs'

const OPS = { signedIn: true, loaded: true, machines: { P: { online: true, launcher: { profiles: [] } } } }
const friend = key => ({ id: fid('P', key), node: 'P', agent: '小牧', nick: '小牧', engine: 'claude', status: 'offline', partnerId: PID('P', key) })
const row = key => ({ kind: 'claude', name: '小牧', engine: 'claude', pid: 11, status: 'idle', by_asn: true, cwd: '', session_id: 's', live: true, ...(key ? { partner_id: PID('P', key) } : {}) })
const known = key => ({ name: '小牧', engine: 'claude', partner_id: key ? PID('P', key) : null })

async function below(rows, list) {
  const ran = []
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows, known: list }) }, getFriends: () => ['第一位', '第二位'].map(friend), getSelfNode: () => 'P', getOpsCtx: () => OPS,
    runOp: async (_, f, op) => { ran.push([f.partnerId, op]); return { phase: 'done', text: '' } },
    setTimer: () => 1, clearTimer: () => {}, log: () => {},
  })
  tm.open(); await waitFor(() => tm.view().loaded)
  const left = tm.view().known
  for (const k of left) if (k.canWake) await tm.wake(k.who)
  tm.close()
  return { who: left.map(k => k.who), ran }
}

test('#7765 兩位同名、第一位在執行：第二位照樣列在下面，喚醒的是他', async () => {
  const { who, ran } = await below([row('第一位')], [known('第一位'), known('第二位')])
  assert.deepEqual(who, [PID('P', '第二位')])
  assert.deepEqual(ran, [[PID('P', '第二位'), 'resume']])
})

test('#7765 兩位都在執行：下面一位都不列', async () => {
  assert.deepEqual((await below([row('第一位'), row('第二位')], [known('第一位'), known('第二位')])).who, [])
})

test('#7765 在執行的那一列查不到代號、或下面是沒有代號的舊記錄：照舊看名字', async () => {
  assert.deepEqual((await below([row('')], [known('第一位'), known('第二位')])).who, [])
  assert.deepEqual((await below([row('第一位')], [known('')])).who, [])
})
