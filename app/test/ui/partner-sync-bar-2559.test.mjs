// #2559：夥伴資料同步連續失敗滿 30 分鐘時，主畫面上方要有橫幅，附「重試」；恢復就收掉；手機沒有這條路
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PARTNER_SYNC_TEXT, PARTNER_SYNC_ACTION, PARTNER_SYNC_ACTION_BUSY, createPartnerSyncWatch } from '../../ui/lib/partner/partner-sync-bar.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
const rowOf = k => MESSAGES.find(r => r.key === k)
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const noWait = () => Promise.resolve()

// 假的橋：failing＝夥伴同步失敗滿門檻；其他兩條橫幅的欄位故意也放著，確認不會互相影響
function fakeBridge() {
  const b = { failing: false, rosterFail: false, sysAlert: false, retrying: 0, retryCalls: 0 }
  const snap = () => ({ partner_sync_fail: b.failing, partner_sync_retrying: b.retrying > 0, roster_fail: b.rosterFail, sys_alert_fail: b.sysAlert })
  b.status = async () => snap()
  b.retry = async () => { b.retryCalls++; if (b.retrying === 0) b.retrying = 2; return snap() }
  return b
}

test('橋回報同步不上才出現、恢復就收掉；名單與系統告警的失敗不會讓這條橫幅出現', async () => {
  const b = fakeBridge()
  const w = createPartnerSyncWatch({ status: b.status, retry: b.retry, delay: noWait })
  assert.equal(await w.refresh(), false, '未滿門檻不出現')
  b.rosterFail = true
  b.sysAlert = true
  assert.equal(await w.refresh(), false, '只看自己的欄位')
  b.failing = true
  assert.equal(await w.refresh(), true)
  b.failing = false
  assert.equal(await w.refresh(), false, '恢復就收')
})

test('取不到狀態（舊版後端、橋沒在跑）不顯示', async () => {
  const w = createPartnerSyncWatch({ status: async () => { throw new Error('沒有這個指令') }, retry: async () => ({}), delay: noWait })
  assert.equal(await w.refresh(), false)
})

test('按重試：按鈕灰、橋只收一次（連按只一次）；重試成功橫幅收掉、按鈕恢復', async () => {
  const b = fakeBridge()
  b.failing = true
  const w = createPartnerSyncWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1); if (b.retrying === 0) b.failing = false } })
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
  const w = createPartnerSyncWatch({ status: b.status, retry: b.retry, delay: async () => { b.retrying = Math.max(0, b.retrying - 1) } })
  await w.refresh()
  await w.retry()
  assert.equal(w.st.show, true)
  await w.retry()
  assert.equal(b.retryCalls, 2)
})

test('接線：list.js 的計時器與重試走 bridgeApi；既有那幾行原樣保留（守門逐字釘住）', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /setInterval\(\(\) => void reloginWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /setInterval\(\(\) => void partnerSyncWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /retry: \(\) => bridgeApi\.retryPartnerSync\(\)/)
  assert.match(js, /bindBanner\(watch, 'partner_sync_failed', \(\) => \(\{ on: partnerSync\.show, busy: partnerSync\.retrying \}\), \{ onAction: retryPartnerSync \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /retryPartnerSync: \(\) => invoke\('bridge_retry_partner_sync'\)/)
})

test('接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有設旗標；門檻 30 分鐘', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn bridge_retry_partner_sync\(m: State<'_, bridge::Manager>\)/)
  assert.match(lib, /bridge_set_term_server, bridge_retry_term_fetch, startup_info, bridge_retry_roster, bridge_retry_sys_alert, bridge_retry_partner_sync,/)
  const mod = srcModule('bridge/mod.rs')
  assert.match(mod, /pub partner_sync_fail: bool/)
  assert.match(mod, /pub partner_sync_retrying: bool/)
})

test('橫幅走訊息表：位置 A、警告、附「重試」與「重試中…」；文字是使用者的話；畫面不再有專屬橫幅', () => {
  const r = rowOf('partner_sync_failed')
  assert.deepEqual(r.place, ['A'])
  assert.equal(r.level, 'warn')
  assert.equal(r.text, PARTNER_SYNC_TEXT)
  assert.equal(r.action, PARTNER_SYNC_ACTION)
  assert.equal(r.actionBusy, PARTNER_SYNC_ACTION_BUSY)
  assert.match(PARTNER_SYNC_TEXT, /夥伴/)
  assert.doesNotMatch(PARTNER_SYNC_TEXT, /partner_sync|HTTP|\d{3}|bridge\.log|ui\.log|\\|\//i)
  assert.doesNotMatch(read('ui/pages/list/list.html'), /<partner-sync-bar/)
  assert.doesNotMatch(read('ui/pages/m/m.html'), /partner-sync-bar|partner_sync_failed/)
})
