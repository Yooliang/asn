import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { notify, registerSink } from '../../ui/lib/notice/notify.mjs'
import { bindBanner } from '../../ui/lib/notice/banner-bind.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { ROSTER_FAIL_ACTION, ROSTER_FAIL_ACTION_BUSY } from '../../ui/lib/roster/roster-fail-bar.mjs'
import { progressText, updateNoticeText } from '../../ui/lib/update/update.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = p => fs.readFileSync(path.join(UI, p), 'utf8').replace(/\r\n/g, '\n')
const notifyPage = text => notify('page_failed', { text })
const rowOf = k => MESSAGES.find(r => r.key === k)

function rig() {
  const host = createBannerHost({ log: () => {} })
  registerSink('A', bannerSink(host))
  const subs = []
  const watch = (get, cb) => { subs.push([get, cb, get()]); cb() }
  const tick = () => { for (const s of subs) { const now = s[0](); if (now !== s[2]) { s[2] = now; s[1]() } } }
  return { host, watch, tick }
}

test('#4455 五種專屬橫幅都在訊息表：位置 A，各一列；有動作的警告附動作，「進行中」的字也在表裡', () => {
  const keys = ['roster_upload_failed', 'sys_alert_failed', 'partner_sync_failed', 'partner_directory_failed', 'relogin_needed', 'login_not_saved', 'update_available', 'update_running', 'update_failed']
  for (const k of keys) {
    const r = rowOf(k)
    assert.ok(r, k)
    assert.deepEqual(r.place, ['A'], k)
    assert.equal(MESSAGES.filter(x => x.key === k).length, 1, k)
  }
  for (const k of ['roster_upload_failed', 'sys_alert_failed', 'partner_sync_failed']) assert.equal(rowOf(k).actionBusy, '重試中…', k)
  assert.equal(rowOf('update_available').action, '更新')
  assert.equal(rowOf('update_failed').action, '重試')
  assert.equal(rowOf('update_failed').level, 'warn')
  assert.equal(rowOf('update_running').action ?? '', '')
})

test('#4455 「重試中…」：進行中橫幅換字、按不動；做完恢復可按，成功就撤掉', () => {
  const { host, watch, tick } = rig()
  const st = { show: true, retrying: false }
  let runs = 0
  bindBanner(watch, 'roster_upload_failed', () => ({ on: st.show, busy: st.retrying }), { onAction: () => { runs++ } })
  assert.equal(host.current().action, ROSTER_FAIL_ACTION)
  assert.equal(host.current().busy, false)
  assert.equal(host.act('roster_upload_failed'), true)
  assert.equal(runs, 1)
  st.retrying = true
  tick()
  assert.equal(host.current().action, ROSTER_FAIL_ACTION_BUSY)
  assert.equal(host.current().busy, true)
  assert.equal(host.act('roster_upload_failed'), false, '進行中按了不作用')
  assert.equal(runs, 1)
  assert.equal(host.size(), 1, '換字不是再多一條')
  st.retrying = false
  tick()
  assert.equal(host.current().action, ROSTER_FAIL_ACTION)
  st.show = false
  tick()
  assert.equal(host.current(), null, '成功：撤掉')
})

test('#4455 有新版 → 下載中 → 失敗可重試：同一個狀態機，一次只有一條，文字隨進度更新', () => {
  const { host, watch, tick } = rig()
  const upd = { phase: 'available', info: { version: '9.9.9', notes: '修好很多事' }, done: 0, total: null, error: '' }
  let installs = 0
  const install = () => { installs++ }
  bindBanner(watch, 'update_available', () => ({ on: upd.phase === 'available', slots: { text: updateNoticeText(upd.info) } }), { onAction: install })
  bindBanner(watch, 'update_running', () => ({ on: upd.phase === 'installing', slots: { text: progressText(upd.done, upd.total) } }))
  bindBanner(watch, 'update_failed', () => ({ on: upd.phase === 'failed', slots: { text: upd.error } }), { onAction: install })
  assert.equal(host.current().text, '有新版本 9.9.9：修好很多事')
  assert.equal(host.current().action, '更新')
  host.act('update_available')
  assert.equal(installs, 1)
  upd.phase = 'installing'; upd.done = 1048576; upd.total = 4194304
  tick()
  assert.equal(host.size(), 1)
  assert.equal(host.current().text, progressText(1048576, 4194304))
  upd.done = 2097152
  tick()
  assert.equal(host.current().text, progressText(2097152, 4194304), '進度變了字跟著變')
  assert.equal(host.size(), 1)
  upd.phase = 'failed'; upd.error = '網路中斷了'
  tick()
  assert.equal(host.size(), 1)
  assert.equal(host.current().text, '更新失敗：網路中斷了')
  assert.equal(host.current().action, '重試')
  host.act('update_failed')
  assert.equal(installs, 2)
})

test('#4455 按 × 關掉：同一次狀態內不再冒出來（進度文字一直跳也不會），狀態結束再成立才再出現', () => {
  const { host, watch, tick } = rig()
  const upd = { on: true, text: '下載中 10%' }
  bindBanner(watch, 'update_running', () => ({ on: upd.on, slots: { text: upd.text } }))
  assert.equal(host.current().text, '下載中 10%')
  assert.equal(host.dismiss('update_running'), true)
  assert.equal(host.current(), null)
  upd.text = '下載中 20%'
  tick()
  assert.equal(host.current(), null, '進度更新不把關掉的橫幅叫回來')
  upd.on = false
  tick()
  upd.on = true; upd.text = '下載中 5%'
  tick()
  assert.equal(host.current().text, '下載中 5%', '狀態結束後再成立，會再出現')
})

test('#4455 常駐橫幅在時，操作失敗（page_failed，有秒數）仍然排在前面顯示，到期後常駐的接回來', () => {
  let t = null
  const h2 = createBannerHost({ log: () => {}, setTimer: fn => { t = fn; return 1 }, clearTimer: () => {} })
  registerSink('A', bannerSink(h2))
  const st = { show: true }
  const watch = (get, cb) => { cb() }
  bindBanner(watch, 'roster_upload_failed', () => ({ on: st.show }), { onAction: () => {} })
  assert.equal(h2.current().text, rowOf('roster_upload_failed').text)
  notifyPage('最多只能釘選 50 個對話，請先取消一些再釘選。')
  assert.equal(h2.current().text, '最多只能釘選 50 個對話，請先取消一些再釘選。', '操作失敗要看得到')
  t()
  assert.equal(h2.current().text, rowOf('roster_upload_failed').text, '到期後常駐的接回來')
})

test('#4455 守門：ui 底下沒有繞過 notify 自己畫的頂端橫幅（掛 banner 的 asn-note 只准在清單內，清單只准減少）', () => {
  const ALLOWED = new Map([
    ['lib/notice/banner-host.mjs', '橫幅宿主本身'],
    ['lib/chat/chatpane/template.mjs', '對話窗內的停止與登入說明（位置 B 搬進來前，#4365）'],
    ['pages/m/m.html', '手機的夥伴詢問入口條（#4365 搬進來）'],
  ])
  const found = new Set()
  const walk = dir => {
    for (const e of fs.readdirSync(path.join(UI, dir), { withFileTypes: true })) {
      const { name: entry } = e
      const rel = path.posix.join(dir, entry)
      if (entry === 'vendor' || entry === 'node_modules') continue
      if (e.isDirectory()) walk(rel)
      else if (/\.(mjs|js|html)$/.test(entry) && /<asn-note[^>]*\bbanner\b/.test(read(rel))) found.add(rel)
    }
  }
  walk('.')
  const extra = [...found].filter(f => !ALLOWED.has(f))
  assert.deepEqual(extra, [], '這些檔自己畫了頂端橫幅：改走 notify 的訊息表（先在 docs/通知種類.md 登記）')
  const gone = [...ALLOWED.keys()].filter(f => !found.has(f))
  assert.deepEqual(gone, [], '清單裡這些已經沒有橫幅了，請從清單刪掉（只准減少）')
  const OLD_TAGS = /<(relogin-bar|roster-fail-bar|sys-alert-bar|partner-sync-bar)\b|class="upd-bar"/
  for (const p of ['list/list.html', 'm/m.html', 'chat/chat.html'].map(f => 'pages/' + f)) assert.doesNotMatch(read(p), OLD_TAGS, p)
})
