import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'
import { imageFromBlob } from '../../ui/lib/photo/photo-canvas.mjs'
import { PHOTO_LOCATION_KEY, photoLocationWanted } from '../../ui/lib/settings/account-security.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { SecurityAccountPanel } from '../../ui/lib/settings/security-account-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const KT = new URL('../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/', import.meta.url)
const kt = name => fs.readFileSync(new URL(name, KT), 'utf8')

function fakeShell(start = 'ask') {
  const calls = []
  let state = start
  const win = {
    AsnAndroid: {
      vibrate() {},
      photoLocationState: () => state,
      photoKeepLocation: (on, ask) => { calls.push(['keep', on, ask]); return state },
      photoLocationSettings: () => { calls.push(['settings']); return true },
    },
  }
  return { win, calls, set: s => { state = s } }
}

function fakePhone(start = 'ask') {
  const calls = [], subs = { perm: [], fg: [] }
  let state = start
  return {
    calls, subs, set: s => { state = s },
    state: () => state,
    keep: (on, ask) => { calls.push(['keep', on, ask]); return state },
    openSettings: () => { calls.push(['settings']); return true },
    onEvent: fn => { subs.perm.push(fn); return () => {} },
    onForeground: fn => { subs.fg.push(fn); return () => {} },
  }
}

const store = start => {
  const s = { ...start }, sent = []
  return { sent, api: { status: async () => ({ signed_in: true }), getAccountSecurity: async () => ({ ...s }), setAccountSecurity: async (k, on) => { sent.push([k, on]); s[k] = on; return { ...s } } } }
}
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const toggleOf = m => m.findAll('button.asn-toggle[role=switch]').find(e => e.getAttribute('aria-label') === SECURITY_TEXT.photoLocation)
const fixOf = m => m.findAll('button.asn-photo-phone-fix')[0]

test('#7020 外殼的照片位置：狀態只認四種，打開、要不要問權限照原樣交給外殼；舊外殼沒有這組方法就是 null', () => {
  const f = fakeShell('granted')
  const photo = androidBridge(f.win, { log: () => {} }).photo
  assert.equal(photo.state(), 'granted')
  for (const s of ['none', 'ask', 'denied']) { f.set(s); assert.equal(photo.state(), s) }
  f.set('weird'); assert.equal(photo.state(), 'unknown')
  f.set('ask')
  photo.keep(true, true); photo.keep(false); photo.keep('yes', 1)
  assert.deepEqual(f.calls, [['keep', true, true], ['keep', false, false], ['keep', false, false]])
  assert.equal(photo.openSettings(), true)
  assert.equal(androidBridge({ AsnAndroid: { vibrate() {} } }, { log: () => {} }).photo, null)
})

test('#7020 每次傳照片讀設定時告訴手機外殼：打開才要問權限，讀不到設定就不碰外殼', async () => {
  for (const on of [true, false]) {
    const phone = fakePhone()
    assert.equal(await photoLocationWanted({ api: { getAccountSecurity: async () => ({ [PHOTO_LOCATION_KEY]: on }) }, phone, log: () => {} }), on)
    assert.deepEqual(phone.calls, [['keep', on, on]])
  }
  const phone = fakePhone()
  assert.equal(await photoLocationWanted({ api: { getAccountSecurity: async () => { throw new Error('down') } }, phone, log: () => {} }), false)
  assert.deepEqual(phone.calls, [])
})

test('#7020 手機上照片本身沒有位置也要讀設定（外殼才知道下一次選照片要接手）；電腦照舊不讀', async () => {
  const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
  for (const [askEvenWithout, want] of [[true, 1], [false, 0]]) {
    let asked = 0
    await assert.rejects(() => imageFromBlob(blob, 'a.jpg', { keepLocation: async () => { asked++; return true }, askEvenWithout }))
    assert.equal(asked, want)
  }
})

test('#7020 安全性頁：打開時在手機上問權限；被拒絕寫明照樣傳、不帶位置，按鈕再問或去系統設定；給了就說會開檔案畫面', async () => {
  const s = store({ [PHOTO_LOCATION_KEY]: false })
  const phone = fakePhone('ask')
  const m = mountComponent(SecurityAccountPanel, { api: s.api, editable: true, phone })
  try {
    await settle(m)
    assert.deepEqual(phone.calls, [['keep', false, false]], '開頁只同步，不問')
    assert.equal(fixOf(m), undefined, '關著不提權限')
    await m.trigger(toggleOf(m), 'click')
    await settle(m)
    assert.deepEqual(s.sent, [[PHOTO_LOCATION_KEY, true]])
    assert.deepEqual(phone.calls.at(-1), ['keep', true, true], '打開那一下才問')
    assert.ok(m.container.textContent.includes(SECURITY_TEXT.photoPhoneOff))
    assert.equal(fixOf(m).textContent.trim(), SECURITY_TEXT.photoPhoneAllow)
    await m.trigger(fixOf(m), 'click')
    assert.deepEqual(phone.calls.at(-1), ['keep', true, true])
    phone.set('denied'); phone.subs.perm.forEach(fn => fn({ t: 'perm', state: 'denied' }))
    await settle(m)
    assert.equal(fixOf(m).textContent.trim(), SECURITY_TEXT.photoPhoneSettings)
    await m.trigger(fixOf(m), 'click')
    assert.deepEqual(phone.calls.at(-1), ['settings'])
    phone.set('granted'); phone.subs.fg.forEach(fn => fn(true))
    await settle(m)
    assert.equal(fixOf(m), undefined)
    assert.ok(m.container.textContent.includes(SECURITY_TEXT.photoPhoneOn))
    assert.ok(!m.container.textContent.includes(SECURITY_TEXT.photoPhoneOff))
  } finally { m.unmount() }
})

test('#7020 電腦與網頁沒有手機外殼：安全性頁不出現手機權限那幾句', async () => {
  const s = store({ [PHOTO_LOCATION_KEY]: true })
  const m = mountComponent(SecurityAccountPanel, { api: s.api, editable: true, phone: null })
  try {
    await settle(m)
    for (const k of ['photoPhoneOff', 'photoPhoneOn']) assert.ok(!m.container.textContent.includes(SECURITY_TEXT[k]), k)
    assert.equal(fixOf(m), undefined)
  } finally { m.unmount() }
})

test('#7020 安卓外殼：開關打開、權限給了、選的是照片、不是當場拍，才改用文件選擇器並要原檔；其他一律交回原本的選擇器', () => {
  const pick = kt('PhotoPick.kt'), chrome = kt('PhotoChromeClient.kt'), main = kt('MainActivity.kt'), bridge = kt('AsnBridge.kt')
  assert.match(pick, /needsPermission\(\) && prefs\(ctx\)\.getBoolean\(KEEP, false\) && granted\(ctx\) && PickTypes\.wantsImages\(params\.acceptTypes, params\.isCaptureEnabled\)/)
  assert.match(pick, /Intent\.ACTION_OPEN_DOCUMENT/)
  assert.match(pick, /MediaStore\.setRequireOriginal\(media\)/)
  assert.match(pick, /openInputStream\(whole\)[\s\S]{0,200}catch \(e: Exception\)[\s\S]{0,160}\n\s*uri\n/, '原檔讀不到就照原本的檔送')
  assert.match(pick, /if \(on && ask && now == "ask"\)/, '只有打開又要問時才跳權限')
  assert.match(chrome, /PhotoPick\.takesOver\(activity, fileChooserParams\) && PhotoPick\.open\(activity, filePathCallback, fileChooserParams\)\) return true\s*return inner\.onShowFileChooser/)
  assert.match(main, /PhotoPick\.install\(this, webView\)/)
  assert.match(main, /requestCode == PhotoPick\.REQ_LOCATION/)
  for (const f of ['photoLocationState', 'photoKeepLocation', 'photoLocationSettings']) assert.match(bridge, new RegExp(`@JavascriptInterface fun ${f}\\(`))
})
