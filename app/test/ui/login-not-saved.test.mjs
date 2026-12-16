import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { bindBanner } from '../../ui/lib/notice/banner-bind.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_TEXT, RELOGIN_BAR_ACTION } from '../../ui/lib/account/login.mjs'
import { createReloginWatch, reloginBarText } from '../../ui/lib/account/relogin-bar.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const TEXT = '這次登入沒能保存，下次開啟需要重新登入'
const rowOf = k => MESSAGES.find(r => r.key === k)

function rig(cur, device = 'desk') {
  const host = createBannerHost({ log: () => {} })
  registerSink('A', bannerSink(host))
  const out = { goLogin: 0, subs: [] }
  const watch = (get, cb) => { out.subs.push([get, cb, get()]); cb() }
  out.w = createReloginWatch({ status: async () => cur, canSkipLogin: () => true, reactive: x => x })
  const w = out.w
  bindBanner(watch, 'relogin_needed', () => ({ on: w.st.show, slots: { text: reloginBarText(device) } }), { onAction: () => { out.goLogin++ }, onClose: w.dismiss })
  bindBanner(watch, 'login_not_saved', () => ({ on: w.st.notSavedShow }), { onAction: () => { out.goLogin++ }, onClose: w.dismissNotSaved })
  out.refresh = async () => { await w.refresh(); for (const s of out.subs) { const now = s[0](); if (now !== s[2]) { s[2] = now; s[1]() } } }
  return { host, out }
}

test('提示的文字固定', () => {
  assert.equal(LOGIN_NOT_SAVED_TEXT, TEXT)
  assert.equal(LOGIN_NOT_SAVED_ACTION, '重新登入')
})

test('訊息表：兩條都在位置 A、警告、附登入動作', () => {
  for (const k of ['relogin_needed', 'login_not_saved']) {
    const r = rowOf(k)
    assert.deepEqual(r.place, ['A'], k)
    assert.equal(r.level, 'warn', k)
  }
  assert.equal(rowOf('relogin_needed').action, RELOGIN_BAR_ACTION)
  assert.equal(rowOf('login_not_saved').action, LOGIN_NOT_SAVED_ACTION)
  assert.equal(rowOf('login_not_saved').text, TEXT)
})

test('旗標為真就顯示（警告、附登入動作）；按動作走原本的登入流程；為假或沒有欄位就收起來', { timeout: 10000 }, async () => {
  const cur = { signed_in: true, login_not_saved: true }
  const { host, out } = rig(cur)
  assert.equal(host.current(), null, '還沒查狀態：不顯示')
  await out.refresh()
  const c = host.current()
  assert.equal(c.text, TEXT)
  assert.equal(c.kind, 'warn')
  assert.equal(c.action, LOGIN_NOT_SAVED_ACTION)
  host.act(c.key)
  assert.equal(out.goLogin, 1)
  cur.login_not_saved = false
  await out.refresh()
  assert.equal(host.current(), null, '旗標變假：收起來')
  delete cur.login_not_saved
  await out.refresh()
  assert.equal(host.current(), null, '沒有這個欄位：不顯示')
})

test('「需要重新登入」和「這次登入沒能保存」同時成立時只顯示一條（重新登入那條）', { timeout: 10000 }, async () => {
  const cur = { signed_in: false, login_not_saved: true }
  const { host, out } = rig(cur)
  await out.refresh()
  assert.equal(host.size(), 1, '一次只有一條')
  assert.equal(host.current().text, reloginBarText('desk'))
  cur.signed_in = true
  await out.refresh()
  assert.equal(host.size(), 1)
  assert.equal(host.current().text, TEXT, '重新登入條消失後才輪到提示')
})

test('關掉後同一次啟動不再出現；重新啟動（重新建立）狀態還在就再出現', { timeout: 10000 }, async () => {
  const cur = { signed_in: true, login_not_saved: true }
  const first = rig(cur)
  await first.out.refresh()
  assert.equal(first.host.dismiss(first.host.current().key), true)
  assert.equal(first.host.current(), null, '關掉了')
  await first.out.refresh()
  assert.equal(first.host.current(), null, '同一次啟動再查狀態也不再出現')
  const second = rig(cur)
  await second.out.refresh()
  assert.equal(second.host.current().text, TEXT, '重新啟動：狀態還在，再出現')
})

test('電腦與手機都接上同一組：兩條橫幅走 bindBanner，畫面上不再有專屬標籤', () => {
  const dj = read('ui/pages/list/list.js'), mj = read('ui/pages/m/m.js')
  assert.match(dj, /bindBanner\(watch, 'relogin_needed', \(\) => \(\{ on: reloginBar\.show, slots: \{ text: reloginBarText\('desk'\) \} \}\), \{ onAction: goLoginHere, onClose: dismissReloginBar \}\)/)
  assert.match(dj, /bindBanner\(watch, 'login_not_saved', \(\) => \(\{ on: reloginBar\.notSavedShow \}\), \{ onAction: goLoginHere, onClose: dismissNotSaved \}\)/)
  assert.match(mj, /bindBanner\(watch, 'relogin_needed', \(\) => \(\{ on: reloginBar\.show, slots: \{ text: reloginBarText\('phone'\) \} \}\), \{ onAction: goLogin, onClose: dismissReloginBar \}\)/)
  assert.match(mj, /bindBanner\(watch, 'login_not_saved', \(\) => \(\{ on: reloginBar\.notSavedShow && !pqBar\.value \}\), \{ onAction: goLogin, onClose: dismissNotSaved \}\)/)
  for (const f of ['ui/pages/list/list.html', 'ui/pages/m/m.html']) assert.doesNotMatch(read(f), /<relogin-bar|reloginBar\.notSavedShow/, f)
})
