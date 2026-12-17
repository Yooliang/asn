import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { OPS_RETRY_BASE_MS, OPS_RETRY_MAX_MS, createOpsRetry, opsRetryDelay } from '../../ui/lib/chat/actionbar.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

function harness({ visible = true, online = true } = {}) {
  const state = { visible, online, runs: 0, timers: [], visFns: [], focusFns: [], onlineFns: [] }
  const screen = {
    visible: () => state.visible,
    refresh: async () => {},
    onVisibility: fn => { state.visFns.push(fn); return () => {} },
    onFocus: fn => { state.focusFns.push(fn) },
  }
  const network = { online: () => state.online, onOnline: fn => { state.onlineFns.push(fn) } }
  const retry = createOpsRetry({
    run: () => { state.runs++ },
    screen,
    network,
    setTimer: (f, ms) => { state.timers.push({ f, ms }); return state.timers.length },
    clearTimer: () => {},
  })
  const fire = async () => { const t = state.timers.shift(); assert.ok(t, '有排好的重查'); await t.f() }
  return { state, retry, fire }
}

test('管理查詢失敗重查：間隔逐次加倍、封頂，成功後歸零（#4867）', async () => {
  assert.deepEqual([0, 1, 2, 3, 10].map(opsRetryDelay), [5_000, 10_000, 20_000, 40_000, OPS_RETRY_MAX_MS])
  const { state, retry, fire } = harness()
  retry.fail()
  assert.equal(state.timers[0].ms, OPS_RETRY_BASE_MS)
  await fire()
  assert.equal(state.runs, 1)
  retry.fail()
  assert.equal(state.timers[0].ms, 10_000, '第二次失敗等更久，不再每 5 秒打')
  retry.ok()
  retry.fail()
  assert.equal(state.timers.at(-1).ms, OPS_RETRY_BASE_MS, '成功後退避歸零')
})

test('管理查詢失敗重查：視窗看不到不重查，轉可見補一次（#4867）', async () => {
  const { state, retry, fire } = harness()
  retry.fail()
  state.visible = false
  await fire()
  assert.equal(state.runs, 0, '縮到系統匣不重查')
  assert.equal(state.timers.length, 0, '看不到時不排下一次')
  state.visible = true
  for (const fn of state.visFns) fn()
  assert.equal(state.runs, 1, '轉可見補查一次')
  for (const fn of state.visFns) fn()
  assert.equal(state.runs, 1, '補完不再重複補')
})

test('管理查詢失敗重查：離線不每 5 秒打，恢復連線補一次（#4867）', async () => {
  const { state, retry } = harness({ online: false })
  retry.fail()
  assert.equal(state.timers[0].ms, OPS_RETRY_MAX_MS, '離線時只留封頂間隔的保底')
  state.online = true
  for (const fn of state.onlineFns) fn()
  assert.equal(state.runs, 1, '恢復連線立刻補查')
})

test('管理查詢失敗重查：卸下後不再重查（#4867）', async () => {
  const { state, retry, fire } = harness()
  retry.fail()
  retry.stop()
  await fire()
  assert.equal(state.runs, 0)
})

test('管理查詢失敗重查接線：對話視窗與名單視窗都交進畫面與網路（#4867）', () => {
  assert.match(read('ui/lib/chat/actionbar.mjs'), /createOpsRetry\(\{ run:.*screen: props\.screen, network: props\.network \}\)/)
  assert.doesNotMatch(read('ui/lib/chat/actionbar.mjs'), /setTimeout\(\(\) => \{ if \(props\.friend\) void loadOps\(\) \}, 5000\)/)
  assert.match(read('ui/lib/chat/chatpane/template.mjs'), /:screen="screen" :network="network"/)
  assert.match(read('ui/pages/chat/chat.html'), /:screen="paneScreen" :network="pageNetwork"/)
  assert.match(read('ui/pages/chat/chat.js'), /const paneScreen = windowScreen\(pageScreen/)
  assert.match(read('ui/pages/list/list.html'), /:screen="listScreen" :network="pageNetwork"/)
})
