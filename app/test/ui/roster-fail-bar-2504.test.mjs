// #2504：名單上傳連續失敗滿 5 分鐘，主畫面上方要有橫幅（位置 C），附「重試」；恢復就收掉；手機沒有這條路
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROSTER_FAIL_TEXT, ROSTER_FAIL_ACTION, ROSTER_FAIL_ACTION_BUSY, createRosterFailWatch } from '../../ui/lib/roster/roster-fail-bar.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
const rowOf = k => MESSAGES.find(r => r.key === k)
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const noWait = () => Promise.resolve()

// 假的橋：failing＝橋回報名單失敗（滿 5 分鐘才成立）；retrying＝重傳進行中
function fakeBridge() {
  const b = { failing: false, retrying: 0, retryCalls: 0, statusCalls: 0, status: null, retry: null }
  b.status = async () => { b.statusCalls++; return { roster_fail: b.failing, roster_retrying: b.retrying > 0 } }
  b.retry = async () => {
    b.retryCalls++
    if (b.retrying === 0) b.retrying = 2   // 已在重傳就不再多觸發（和橋端一樣）
    return { roster_fail: b.failing, roster_retrying: b.retrying > 0 }
  }
  return b
}

test('橋回報失敗才出現、回報恢復就收掉；沒滿 5 分鐘（橋回 false）不出現', async () => {
  const b = fakeBridge()
  const w = createRosterFailWatch({ status: b.status, retry: b.retry, delay: noWait })
  assert.equal(await w.refresh(), false, '一開始沒事不出現')
  b.failing = false
  assert.equal(await w.refresh(), false, '失敗未滿 5 分鐘（橋還回 false）不出現')
  b.failing = true
  assert.equal(await w.refresh(), true, '橋說失敗滿 5 分鐘：出現')
  assert.equal(w.st.show, true)
  b.failing = false
  assert.equal(await w.refresh(), false, '恢復成功：收掉')
})

test('取不到狀態（舊版後端、橋沒在跑）不顯示，不吵人', async () => {
  const w = createRosterFailWatch({ status: async () => { throw new Error('沒有這個指令') }, retry: async () => ({}), delay: noWait })
  assert.equal(await w.refresh(), false)
})

test('按重試：進行中按鈕灰（retrying）、橋只收一次；重傳成功橫幅收掉、按鈕恢復', async () => {
  const b = fakeBridge()
  b.failing = true
  const w = createRosterFailWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1); if (b.retrying === 0) b.failing = false } })
  await w.refresh()
  assert.equal(w.st.show, true)
  const seen = []
  const first = w.retry()
  seen.push(w.st.retrying)   // 剛按下去就灰
  const second = w.retry()   // 連按
  const third = w.retry()
  await Promise.all([first, second, third])
  assert.deepEqual(seen, [true])
  assert.equal(b.retryCalls, 1, '連按三次，只對橋要求一次重傳')
  assert.equal(w.st.retrying, false, '做完按鈕恢復可按')
  assert.equal(w.st.show, false, '重傳成功：橫幅收掉')
})

test('重試後仍失敗：橫幅留著、按鈕恢復可再按', async () => {
  const b = fakeBridge()
  b.failing = true
  const w = createRosterFailWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1) } })
  await w.refresh()
  await w.retry()
  assert.equal(w.st.show, true)
  assert.equal(w.st.retrying, false)
  await w.retry()
  assert.equal(b.retryCalls, 2, '恢復可按之後可以再按')
})

test('要求沒送到（橋沒在跑）：橫幅照舊、按鈕恢復，不丟錯到畫面外', async () => {
  const w = createRosterFailWatch({ status: async () => ({ roster_fail: true }), retry: async () => { throw new Error('沒有在運作') }, delay: noWait })
  await w.refresh()
  await w.retry()
  assert.equal(w.st.show, true)
  assert.equal(w.st.retrying, false)
})

test('接線：list.js 沿用登入提醒那條每分鐘的定時、不另開計時器；重試走 bridgeApi.retryRoster', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /setInterval\(\(\) => void reloginWatch\.refresh\(\), 60_000\)/, '登入提醒那行原樣保留（login-notice 守門逐字釘住）')
  assert.match(js, /setInterval\(\(\) => void rosterFailWatch\.refresh\(\), 60_000\)/, '名單橫幅每分鐘讀一次')
  assert.match(js, /retry: \(\) => bridgeApi\.retryRoster\(\)/)
  assert.match(js, /bindBanner\(watch, 'roster_upload_failed', \(\) => \(\{ on: rosterFail\.show, busy: rosterFail\.retrying \}\), \{ onAction: retryRoster \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /retryRoster: \(\) => invoke\('bridge_retry_roster'\)/)
})

test('接線：Rust 端有指令、已註冊，Status 帶 roster_fail／roster_retrying', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn bridge_retry_roster\(m: State<'_, bridge::Manager>\)/)
  assert.match(lib, /bridge_retry_term_fetch, startup_info, bridge_retry_roster,/)
  const mod = srcModule('bridge/mod.rs')
  assert.match(mod, /pub roster_fail: bool/)
  assert.match(mod, /pub roster_retrying: bool/)
})

test('橫幅走訊息表：位置 A、警告、附「重試」與「重試中…」；文字不含開發者細節；畫面不再有專屬橫幅', () => {
  const r = rowOf('roster_upload_failed')
  assert.deepEqual(r.place, ['A'])
  assert.equal(r.level, 'warn')
  assert.equal(r.text, ROSTER_FAIL_TEXT)
  assert.equal(r.action, ROSTER_FAIL_ACTION)
  assert.equal(r.actionBusy, ROSTER_FAIL_ACTION_BUSY)
  assert.match(ROSTER_FAIL_TEXT, /重試/)
  assert.doesNotMatch(ROSTER_FAIL_TEXT, /roster|HTTP|\d{3}|bridge\.log|ui\.log|dropped/i)
  assert.doesNotMatch(read('ui/pages/list/list.html'), /<roster-fail-bar/)
  assert.doesNotMatch(read('ui/pages/m/m.html'), /roster-fail-bar|roster_upload_failed/)
})
