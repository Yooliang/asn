import { test } from 'node:test'
import assert from 'node:assert/strict'
import { currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { createOpRunner } from '../../ui/lib/partner/partner-ops-ui.mjs'

const friend = { id: 'T/小書', node: 'T', agent: '小書', nick: '小書', status: 'online' }
const view = (phase, text) => ({ phase, done: true, text })

function rig(extra = {}) {
  const waits = []
  const timersSet = []
  const records = []
  const dones = []
  const state = { runs: {} }
  const run = (api, f, op) => new Promise(resolve => waits.push({ op, resolve }))
  const runner = createOpRunner({ api: {}, state, run, onRecord: e => records.push(e), onDone: e => dones.push(e.op), setTimer: (f, ms) => { timersSet.push(ms); return timersSet.length }, clearTimer: () => {}, ...extra })
  return { waits, records, dones, state, runner, timersSet }
}

test('#2425 P9 補 同一位連按兩次：前一次比後一次晚做完，兩次都留記錄、都跑完成後的動作', async () => {
  dismissResult()
  const r = rig()
  const first = r.runner.start(friend, 'rename', {})
  const second = r.runner.start(friend, 'model', {})
  r.waits[1].resolve(view('done', '換好了'))
  await second
  assert.equal(r.records.length, 1)
  r.waits[0].resolve(view('done', '改好了'))
  await first
  assert.equal(r.records.length, 2)
  assert.notEqual(r.records[0].text, r.records[1].text)
  assert.deepEqual(r.dones.sort(), ['model', 'rename'])
  assert.equal(r.state.runs[friend.id].op, 'model', '狀態列留的是最後一次')
})

test('#2425 P9 補 被蓋掉的前一次失敗：失敗也留記錄、也跳結果提示，不動狀態列上最後一次', async () => {
  dismissResult()
  const r = rig()
  const first = r.runner.start(friend, 'rename', {})
  const second = r.runner.start(friend, 'model', {})
  r.waits[0].resolve(view('failed', '改名沒成功'))
  await first
  assert.equal(r.records.length, 1)
  assert.equal(r.records[0].tone, 'fail')
  assert.equal(currentResult().kind, 'fail')
  assert.equal(r.state.runs[friend.id].op, 'model')
  assert.equal(r.state.runs[friend.id].view.phase, 'sent')
  r.waits[1].resolve(view('done', '換好了'))
  await second
  assert.equal(r.records.length, 2)
  dismissResult()
})

test('#2425 P9 補 前一次比後一次晚做完：不改狀態列、不再排消失倒數', async () => {
  dismissResult()
  const r = rig()
  const first = r.runner.start(friend, 'rename', {})
  const second = r.runner.start(friend, 'model', {})
  r.waits[1].resolve(view('done', '換好了'))
  await second
  const armed = r.timersSet.length
  const shown = r.state.runs[friend.id]
  assert.ok(armed >= 1, '最後一次做完要排消失倒數')
  r.waits[0].resolve(view('done', '改好了'))
  await first
  assert.equal(r.timersSet.length, armed, '前一次做完不能再排倒數')
  assert.equal(r.state.runs[friend.id], shown, '狀態列還是最後一次的那一格')
  dismissResult()
})

test('#2425 P9 補 前一次晚失敗且失敗行可留在狀態列：狀態列仍是最後一次，失敗走結果提示', async () => {
  dismissResult()
  const r = rig({ failInBar: () => true })
  const first = r.runner.start(friend, 'rename', {})
  const second = r.runner.start(friend, 'model', {})
  r.waits[1].resolve(view('done', '換好了'))
  await second
  const shown = r.state.runs[friend.id]
  r.waits[0].resolve(view('failed', '改名沒成功'))
  await first
  assert.equal(r.state.runs[friend.id], shown, '前一次的失敗不能蓋掉狀態列')
  assert.equal(r.state.runs[friend.id].op, 'model')
  assert.equal(currentResult().kind, 'fail')
  dismissResult()
})
