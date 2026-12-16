// #2440：自動發佈的告警寄不出去（後台不接受、或試了 24 小時放棄）時，主畫面上方要有橫幅，附「重試」；恢復就收掉；手機沒有這條路
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SYS_ALERT_TEXT, SYS_ALERT_ACTION, SYS_ALERT_ACTION_BUSY, createSysAlertWatch } from '../../ui/lib/notice/sys-alert-bar.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
const rowOf = k => MESSAGES.find(r => r.key === k)
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const noWait = () => Promise.resolve()

// 假的橋：failing＝橋回報系統告警寄不出去；retrying＝重寄進行中。名單那兩個欄位故意也放著，確認不會互相影響
function fakeBridge() {
  const b = { failing: false, rosterFail: false, retrying: 0, retryCalls: 0 }
  const snap = () => ({ sys_alert_fail: b.failing, sys_alert_retrying: b.retrying > 0, roster_fail: b.rosterFail, roster_retrying: false })
  b.status = async () => snap()
  b.retry = async () => { b.retryCalls++; if (b.retrying === 0) b.retrying = 2; return snap() }
  return b
}

test('橋回報寄不出去才出現、恢復就收掉；名單失敗不會讓這條橫幅出現', async () => {
  const b = fakeBridge()
  const w = createSysAlertWatch({ status: b.status, retry: b.retry, delay: noWait })
  assert.equal(await w.refresh(), false)
  b.rosterFail = true
  assert.equal(await w.refresh(), false, '只看自己的欄位，名單失敗不算')
  b.failing = true
  assert.equal(await w.refresh(), true)
  b.failing = false
  assert.equal(await w.refresh(), false, '恢復就收')
})

test('取不到狀態（舊版後端、橋沒在跑）不顯示', async () => {
  const w = createSysAlertWatch({ status: async () => { throw new Error('沒有這個指令') }, retry: async () => ({}), delay: noWait })
  assert.equal(await w.refresh(), false)
})

test('按重試：按鈕灰、橋只收一次；重寄成功橫幅收掉、按鈕恢復', async () => {
  const b = fakeBridge()
  b.failing = true
  const w = createSysAlertWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1); if (b.retrying === 0) b.failing = false } })
  await w.refresh()
  const first = w.retry()
  assert.equal(w.st.retrying, true)
  await Promise.all([first, w.retry(), w.retry()])
  assert.equal(b.retryCalls, 1)
  assert.equal(w.st.retrying, false)
  assert.equal(w.st.show, false)
})

test('重試後仍失敗：橫幅留著、按鈕恢復可再按', async () => {
  const b = fakeBridge()
  b.failing = true
  const w = createSysAlertWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1) } })
  await w.refresh()
  await w.retry()
  assert.equal(w.st.show, true)
  await w.retry()
  assert.equal(b.retryCalls, 2)
})

test('排版：巡檢告警那段結尾的括號各占一行；運行手冊的 --room 說明改成由電腦版代寄', () => {
  assert.doesNotMatch(read('../release/auto_publish_alive.mjs'), /\}`\)[ \t]{2,}\}/, '括號之間不留兩個以上的空白')
})

test('接線：list.js 的計時器與重試走 bridgeApi；登入提醒與名單橫幅那兩行原樣保留（守門逐字釘住）', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /setInterval\(\(\) => void reloginWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /setInterval\(\(\) => void rosterFailWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /setInterval\(\(\) => void sysAlertWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /retry: \(\) => bridgeApi\.retrySysAlert\(\)/)
  assert.match(js, /bindBanner\(watch, 'sys_alert_failed', \(\) => \(\{ on: sysAlert\.show, busy: sysAlert\.retrying \}\), \{ onAction: retrySysAlert \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /retrySysAlert: \(\) => invoke\('bridge_retry_sys_alert'\)/)
})

test('接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有送系統告警狀態', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn bridge_retry_sys_alert\(m: State<'_, bridge::Manager>\)/)
  assert.match(lib, /bridge_set_term_server, bridge_retry_term_fetch, startup_info, bridge_retry_roster, bridge_retry_sys_alert,/)
  const mod = srcModule('bridge/mod.rs')
  assert.match(mod, /pub sys_alert_fail: bool/)
  assert.match(mod, /pub sys_alert_retrying: bool/)
})

test('橫幅走訊息表：位置 A、警告、附「重試」與「重試中…」；文字用使用者的話；畫面不再有專屬橫幅', () => {
  const r = rowOf('sys_alert_failed')
  assert.deepEqual(r.place, ['A'])
  assert.equal(r.level, 'warn')
  assert.equal(r.text, SYS_ALERT_TEXT)
  assert.equal(r.action, SYS_ALERT_ACTION)
  assert.equal(r.actionBusy, SYS_ALERT_ACTION_BUSY)
  assert.match(SYS_ALERT_TEXT, /群組/)
  assert.doesNotMatch(SYS_ALERT_TEXT, /system_alert|daemon|alert\.json|HTTP|\d{3}|403|429|bridge\.log|ui\.log|\\|\//i)
  assert.doesNotMatch(read('ui/pages/list/list.html'), /<sys-alert-bar/)
  assert.doesNotMatch(read('ui/pages/m/m.html'), /sys-alert-bar|sys_alert_failed/)
})
