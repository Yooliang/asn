import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { bindBanner } from '../../ui/lib/notice/banner-bind.mjs'
import { initialUpdateState, updateBarOn, updateFailText, updateNoticeText, updateStatus, withAvailable, withFailure, withHidden, withInstalling } from '../../ui/lib/update/update.mjs'
import { remoteUpdateView } from '../../ui/lib/update/remote-update.mjs'
import { stripSlashComments } from '../helpers/name-key-strip.mjs'
import { readFileSync } from 'node:fs'

const RAW = [
  '檢查更新失敗：error sending request for url (https://asnmessenger.web.app/update/latest.json)',
  '檢查更新失敗：error decoding response body',
  '無法檢查更新：invalid updater configuration',
  '下載或驗簽失敗：error decoding response body',
  '下載或驗簽失敗：The signature verification failed',
  '安裝失敗：Permission denied (os error 13)',
  '安裝失敗：failed to run installer',
  'error: unexpected https://example.com/x',
]

test('更新失敗的每一種原因：畫面上沒有英文原文和網址', () => {
  const out = RAW.map(updateFailText)
  for (const t of out) {
    assert.ok(t)
    assert.doesNotMatch(t.replaceAll('ASN', ''), /[A-Za-z]/, t)
  }
  assert.match(out[0], /檢查網路/)
  assert.match(out[4], /不完整，沒有安裝/)
  assert.match(out[5], /不讓 ASN 安裝/)
  assert.equal(updateFailText('正在更新中'), '正在更新中', '本來就是白話的照原樣')
})

test('別台設備更新失敗：滑過去看到的說明也是白話', () => {
  const titleOf = detail => remoteUpdateView({ W: { state: 'failed', detail } }, 'W', true).title
  for (const raw of RAW) assert.doesNotMatch(titleOf(raw).replaceAll('ASN', ''), /[A-Za-z]/, raw)
  assert.equal(titleOf(RAW[4]), updateFailText(RAW[4]))
  assert.equal(titleOf(RAW[0]), '檢查更新失敗：連不上，請檢查網路')
  assert.equal(titleOf(''), '對方更新失敗')
})

test('更新說明第一行的項目符號不帶進橫幅', () => {
  assert.equal(updateNoticeText({ version: '0.4.15', notes: '- 改善：開得更快\n- 修正' }), '有新版本 0.4.15：改善：開得更快')
  assert.equal(updateNoticeText({ version: '0.4.15', notes: '-5 度也能用' }), '有新版本 0.4.15：-5 度也能用')
})

function rig() {
  const host = createBannerHost({ log: () => {} })
  registerSink('A', bannerSink(host))
  const subs = []
  const watch = (get, cb) => { subs.push([get, cb, get()]); cb() }
  const tick = () => { for (const s of subs) { const now = s[0](); if (now !== s[2]) { s[2] = now; s[1]() } } }
  return { host, watch, tick }
}

test('按 × 關掉更新橫幅：自動檢查不吵，自己按「立即檢查」就回來；更新的版本出來也會再出現', () => {
  const { host, watch, tick } = rig()
  let upd = initialUpdateState()
  const set = next => { upd = next; tick() }
  const hide = () => { upd = withHidden(upd) }
  bindBanner(watch, 'update_available', () => ({ on: updateBarOn(upd, 'available'), slots: { text: updateNoticeText(upd.info) } }), { onAction: () => {}, onClose: hide })
  bindBanner(watch, 'update_failed', () => ({ on: updateBarOn(upd, 'failed'), slots: { text: upd.error } }), { onAction: () => {}, onClose: hide })
  const v1 = { version: '9.9.1', notes: '甲' }
  set(withAvailable(upd, v1))
  assert.match(host.current().text, /9\.9\.1/)
  host.dismiss('update_available')
  tick()
  assert.equal(host.current(), null)
  set(withAvailable(upd, v1))
  assert.equal(host.current(), null, '每 6 小時的自動檢查不把同一版叫回來')
  set(withAvailable(upd, v1, true))
  assert.match(host.current()?.text ?? '', /9\.9\.1/, '自己按立即檢查')
  host.dismiss('update_available')
  tick()
  set(withAvailable(upd, { version: '9.9.2', notes: '乙' }))
  assert.match(host.current()?.text ?? '', /9\.9\.2/, '更新的版本')
  set(withFailure(withInstalling(upd), '新版沒有下載完'))
  assert.match(host.current().text, /更新失敗/)
  host.dismiss('update_failed')
  tick()
  assert.equal(host.current(), null)
  set(withAvailable(upd, { version: '9.9.2', notes: '乙' }, true))
  assert.match(host.current()?.text ?? '', /9\.9\.2/, '失敗關掉後，再按立即檢查')
})

test('關掉「有新版」之後去更新又失敗：失敗的橫幅照樣出現', () => {
  const closed = withHidden(withAvailable(initialUpdateState(), { version: '9.9.1' }))
  assert.equal(updateBarOn(closed, 'available'), false)
  assert.equal(updateBarOn(withFailure(withInstalling(closed), '新版沒有下載完'), 'failed'), true)
  assert.equal(updateBarOn(withInstalling(closed), 'installing'), true, '開始安裝就清掉')
  assert.equal(updateBarOn(withFailure(closed, '新版沒有下載完'), 'failed'), true, '失敗也會清掉')
})

test('設定的更新頁：橫幅關掉了就不叫人去按名單上方的按鈕', () => {
  const info = { version: '9.9.9' }
  assert.match(updateStatus({ phase: 'available', info }).head, /名單上方的「更新」/)
  assert.match(updateStatus({ phase: 'available', info, hidden: true }).head, /9\.9\.9，按「立即檢查」/)
  assert.doesNotMatch(updateStatus({ phase: 'available', info, hidden: true }).head, /名單上方/)
  assert.match(updateStatus({ phase: 'failed' }).head, /「重試」/)
  assert.doesNotMatch(updateStatus({ phase: 'failed', hidden: true }).head, /名單上方/)
})

test('接線：檢查和安裝失敗都經過白話，兩條橫幅的關閉都記下來，立即檢查有傳進去', () => {
  const src = f => stripSlashComments(readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8'))
  const prefs = src('startup-prefs.mjs'), list = src('list.js')
  assert.equal(prefs.split('updateFailText(e)').length - 1, 2)
  assert.match(prefs, /withAvailable\(upd, found, manual\)/)
  assert.match(prefs, /hideUpdateBar = \(\) => setUpd\(withHidden\(upd\)\)/)
  for (const [key, phase] of [['update_available', 'available'], ['update_failed', 'failed']]) {
    const line = list.split('\n').find(l => l.includes(`bindBanner(watch, '${key}'`)) ?? ''
    assert.ok(line.includes(`on: updateBarOn(upd, '${phase}')`), `${key} 開不開要看有沒有被關掉`)
    assert.ok(line.includes('onClose: hideUpdateBar'), `${key} 按 × 要記下來`)
  }
  assert.match(list, /hidden: upd\.hidden/)
})
