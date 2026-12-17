import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { OPS_RETRY_BASE_MS, OPS_RETRY_MAX_MS, createOpsRetry, opsRetryDelay } from '../../ui/lib/chat/actionbar.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

function harness({ visible = true, online = true } = {}) {
  const state = { visible, online, runs: 0, timers: [], visFns: [], focusFns: [], onlineFns: [], offs: 0 }
  const screen = {
    visible: () => state.visible,
    refresh: async () => {},
    onVisibility: fn => { state.visFns.push(fn); return () => { state.offs++ } },
    onFocus: fn => { state.focusFns.push(fn); return () => { state.offs++ } },
  }
  const network = { online: () => state.online, onOnline: fn => { state.onlineFns.push(fn); return () => { state.offs++ } } }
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
  assert.equal(state.offs, 3, '卸下時可見、焦點、連線三個監聽都要拿掉')
  await fire()
  assert.equal(state.runs, 0)
})

test('管理查詢失敗重查：排好之後才斷線，到點不打、改排封頂間隔（#4867）', async () => {
  const { state, retry, fire } = harness()
  retry.fail()
  assert.equal(state.timers[0].ms, OPS_RETRY_BASE_MS)
  state.online = false
  await fire()
  assert.equal(state.runs, 0, '到點時離線不打查詢')
  assert.equal(state.timers.at(-1).ms, OPS_RETRY_MAX_MS, '離線改排封頂間隔保底')
  state.online = true
  for (const fn of state.onlineFns) fn()
  assert.equal(state.runs, 1, '恢復連線補查一次')
})

test('管理查詢失敗重查接線：對話視窗與名單視窗都交進畫面與網路（#4867）', () => {
  assert.match(read('ui/lib/chat/actionbar.mjs'), /createOpsRetry\(\{ run:.*screen: props\.screen, network: props\.network \}\)/)
  assert.doesNotMatch(read('ui/lib/chat/actionbar.mjs'), /setTimeout\(\(\) => \{ if \(props\.friend\) void loadOps\(\) \}, 5000\)/)
  assert.match(read('ui/lib/chat/chatpane/template.mjs'), /:screen="screen" :network="network"/)
  assert.match(read('ui/pages/chat/chat.html'), /:screen="paneScreen" :network="pageNetwork"/)
  assert.match(read('ui/pages/chat/chat.js'), /const paneScreen = windowScreen\(pageScreen/)
  const list = read('ui/pages/list/list.html')
  const merged = list.match(/<chat-pane v-for="t in mergedTabs"[^>]*>/s)
  assert.ok(merged, '名單視窗合併模式有 chat-pane')
  assert.match(merged[0], /:screen="listScreen" :network="pageNetwork"/, '合併模式對話要交進畫面與網路')
  const termBar = list.match(/<action-bar v-if="termPaneFriend"[^>]*>/)
  assert.ok(termBar, '名單視窗有終端工具列')
  assert.match(termBar[0], /:screen="listScreen" :network="pageNetwork"/, '終端工具列要交進畫面與網路')
  const settings = list.match(/<settings-panel[^>]*>/)
  assert.ok(settings, '名單視窗有設定頁')
  assert.doesNotMatch(settings[0], /:network=/, '設定頁不收 network，不要接錯')
  const pageScreen = read('ui/shells/page-screen.mjs')
  assert.match(pageScreen, /onFocus: fn => \{ window\.addEventListener\('focus', fn\); return \(\) => window\.removeEventListener\('focus', fn\) \}/)
  assert.match(pageScreen, /onOnline: fn => \{ window\.addEventListener\('online', fn\); return \(\) => window\.removeEventListener\('online', fn\) \}/)
})

function harnessReal({ visible = true, online = true } = {}) {
  const s = { visible, online, runs: 0, refreshes: 0, cleared: 0, seq: 0, timers: new Map(), visFns: [], focusFns: [], onlineFns: [] }
  const screen = {
    visible: () => s.visible,
    refresh: async () => { s.refreshes++ },
    onVisibility: fn => { s.visFns.push(fn); return () => {} },
    onFocus: fn => { s.focusFns.push(fn); return () => {} },
  }
  const network = { online: () => s.online, onOnline: fn => { s.onlineFns.push(fn); return () => {} } }
  const retry = createOpsRetry({
    run: () => { s.runs++ },
    screen,
    network,
    setTimer: (f, ms) => { const id = ++s.seq; s.timers.set(id, { f, ms }); return id },
    clearTimer: id => { s.cleared++; s.timers.delete(id) },
  })
  const fireAll = async () => { for (const [id, t] of [...s.timers]) { s.timers.delete(id); await t.f() } }
  return { s, retry, fireAll }
}

test('管理查詢失敗重查：看不到畫面時來了恢復連線不查，轉可見才補查一次（#4867）', () => {
  const { s, retry } = harnessReal({ visible: false })
  retry.fail()
  s.online = true
  for (const fn of s.onlineFns) fn()
  assert.equal(s.runs, 0, '看不到畫面時恢復連線不查')
  s.visible = true
  for (const fn of s.visFns) fn()
  assert.equal(s.runs, 1, '轉可見才補查')
})

test('管理查詢失敗重查：離線時轉可見或取得焦點不查，恢復連線才補查一次（#4867）', () => {
  const { s, retry } = harnessReal({ online: false })
  retry.fail()
  for (const fn of s.visFns) fn()
  for (const fn of s.focusFns) fn()
  assert.equal(s.runs, 0, '離線時轉可見、取得焦點都不查')
  s.online = true
  for (const fn of s.onlineFns) fn()
  assert.equal(s.runs, 1, '恢復連線才補查')
})

test('管理查詢失敗重查：失敗後又成功，等待中的重查取消，到點也不再查（#4867）', async () => {
  const { s, retry, fireAll } = harnessReal()
  retry.fail()
  retry.ok()
  assert.equal(s.cleared, 1, '成功時取消等待中的計時器')
  await fireAll()
  assert.equal(s.runs, 0, '已經查到了，不再多查')
})

test('管理查詢失敗重查：卸下時清掉計時器，到點也不再去問畫面（#4867）', async () => {
  const { s, retry, fireAll } = harnessReal()
  retry.fail()
  retry.stop()
  assert.equal(s.cleared, 1, '卸下時清掉計時器')
  await fireAll()
  assert.equal(s.runs, 0)
  assert.equal(s.refreshes, 0, '卸下後不再問視窗看不看得到')
})
