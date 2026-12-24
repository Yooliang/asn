import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { gpsExif, webpWithExif, GPS_IFD_TAG } from '../../ui/lib/photo/photo-location.mjs'
import { imageFromBlob } from '../../ui/lib/photo/photo-canvas.mjs'
import { PHOTO_LOCATION_KEY, ACCOUNT_SECURITY_TEXT, accountSecurityState, photoLocationWanted, securityValue } from '../../ui/lib/settings/account-security.mjs'
import { SECURITY_SCOPE_TEXT, SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { SecurityAccountPanel } from '../../ui/lib/settings/security-account-panel.mjs'
import { WEB_BACKEND_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { mountComponent } from '../helpers/render.mjs'

const fixture = name => new Uint8Array(fs.readFileSync(new URL(`../fixtures/photo-gps/${name}`, import.meta.url)))
const SOURCES = { 'gps-mm.jpg': 'image/jpeg', 'gps-ii.jpg': 'image/jpeg', 'gps.webp': 'image/webp', 'gps.png': 'image/png' }
const LAT = [25, 2, 34.56]
const LON = [121, 33, 12.34]
const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n))

function webpExif(b) {
  let i = 12
  while (i + 8 <= b.length) {
    const size = new DataView(b.buffer, b.byteOffset).getUint32(i + 4, true)
    if (ascii(b, i, 4) === 'EXIF') return b.subarray(i + 8, i + 8 + size)
    i += 8 + size + (size % 2)
  }
  return null
}

function gpsTags(tiff) {
  const le = tiff[0] === 0x49
  const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const ifd0 = dv.getUint32(4, le)
  assert.equal(dv.getUint16(ifd0, le), 1, '第一層只留指到拍攝地點的那一筆')
  assert.equal(dv.getUint16(ifd0 + 2, le), GPS_IFD_TAG)
  const gps = dv.getUint32(ifd0 + 10, le)
  const out = {}
  for (let k = 0; k < dv.getUint16(gps, le); k++) {
    const e = gps + 2 + k * 12
    const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le)
    if (type === 5) {
      const at = dv.getUint32(e + 8, le)
      out[tag] = Array.from({ length: count }, (_, n) => Math.round((dv.getUint32(at + n * 8, le) / dv.getUint32(at + n * 8 + 4, le)) * 1e4) / 1e4)
    } else if (type === 2) out[tag] = ascii(tiff, e + 8, Math.min(count, 4)).replace(/\0+$/, '')
  }
  return out
}

const assertHasLocation = (webp, why) => {
  const exif = webpExif(webp)
  assert.ok(exif, `${why}：照片裡要有拍攝資訊區塊`)
  const tags = gpsTags(exif)
  assert.deepEqual([tags[1], tags[2], tags[3], tags[4]], ['N', LAT, 'E', LON], why)
}

const assertNoLocation = (webp, why) => {
  assert.equal(webpExif(webp), null, why)
  assert.equal(gpsExif(webp), null, why)
}

test('#5998 真的帶拍攝地點的照片（Pillow 寫的 JPEG 兩種位元組順序、webp、PNG）：取得出拍攝地點，只留地點、不帶相機型號等其他資訊', () => {
  for (const name of Object.keys(SOURCES)) {
    const exif = gpsExif(fixture(name))
    assert.ok(exif, name)
    const tags = gpsTags(exif)
    assert.deepEqual([tags[1], tags[2], tags[3], tags[4]], ['N', LAT, 'E', LON], name)
    assert.ok(!ascii(exif, 0, exif.length).includes('ASN-test'), `${name}：相機廠牌不跟過去`)
  }
  for (const name of ['plain.webp', 'alpha.webp']) assert.equal(gpsExif(fixture(name)), null, `${name} 本來就沒有拍攝地點`)
  assert.equal(gpsExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2])), null, '壞掉的檔不丟錯')
  assert.equal(gpsExif(null), null)
})

function gpsTagList(tiff) {
  const le = tiff[0] === 0x49
  const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const gps = dv.getUint32(dv.getUint32(4, le) + 10, le)
  return Array.from({ length: dv.getUint16(gps, le) }, (_, k) => dv.getUint16(gps + 2 + k * 12, le))
}

test('#5998 只帶拍攝地點：有相機資訊、沒有地點或地點區塊沒有經緯度的照片取不出東西；地點不在第一層最後一筆也找得到；地點區塊裡的拍攝日期時間、朝向都不帶，只留經緯度、高度與座標基準', async () => {
  assert.equal(gpsExif(fixture('camera-no-gps.jpg')), null, '拍攝時間不能當成地點')
  assert.equal(gpsExif(fixture('gps-no-place.jpg')), null, '地點區塊只有日期時間、沒有經緯度')
  const after = gpsTags(gpsExif(fixture('gps-not-last.jpg')))
  assert.deepEqual([after[1], after[2], after[3], after[4]], ['N', LAT, 'E', LON], '地點不是第一層最後一筆也找得到')
  const exif = gpsExif(fixture('gps-time.jpg'))
  assert.ok(exif)
  assert.deepEqual(gpsTagList(exif), [0, 1, 2, 3, 4, 5, 6, 18])
  const tags = gpsTags(exif)
  assert.deepEqual([tags[1], tags[2], tags[3], tags[4]], ['N', LAT, 'E', LON])
  const text = ascii(exif, 0, exif.length)
  for (const s of ['ASN-test', '2026:12:24']) assert.ok(!text.includes(s), s)
  fakeCanvas(fixture('plain.webp'))
  let asked = 0
  const sent = await imageFromBlob(new Blob([fixture('camera-no-gps.jpg')], { type: 'image/jpeg' }), 'p', { keepLocation: async () => { asked++; return true } })
  assert.equal(asked, 0)
  assertNoLocation(new Uint8Array(Buffer.from(sent.data, 'base64')), '沒有地點的照片開著也不帶')
})

test('#5998 把拍攝地點放回重畫好的 webp：簡單格式、帶透明的延伸格式都放得進去，影像區塊一個位元組都不動', () => {
  const exif = gpsExif(fixture('gps-mm.jpg'))
  for (const name of ['plain.webp', 'alpha.webp']) {
    const src = fixture(name)
    const out = webpWithExif(src, exif, 96, 64)
    assert.equal(ascii(out, 0, 4), 'RIFF')
    assert.equal(new DataView(out.buffer).getUint32(4, true), out.length - 8, `${name}：檔頭長度對得上`)
    assert.equal(ascii(out, 12, 4), 'VP8X', `${name}：改成延伸格式`)
    assert.equal(out[20] & 0x08, 0x08, `${name}：延伸格式標記帶拍攝資訊`)
    const image = ascii(src, 12, 4) === 'VP8X' ? src.subarray(30) : src.subarray(12)
    assert.ok(Buffer.from(out).includes(Buffer.from(image)), `${name}：影像區塊原樣`)
    assertHasLocation(out, name)
  }
  assert.equal(webpWithExif(fixture('gps-mm.jpg'), exif, 96, 64), null, '不是 webp 不處理')
  assert.equal(webpWithExif(fixture('plain.webp'), new Uint8Array(0), 96, 64), null)
})

function fakeCanvas(output) {
  const thumb = `data:image/webp;base64,${Buffer.from(fixture('plain.webp')).toString('base64')}`
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }), toBlob: cb => cb(new Blob([output], { type: 'image/webp' })), toDataURL: () => thumb }) }
  globalThis.createImageBitmap = async () => ({ width: 96, height: 64, close() {} })
}

test('#5998 選圖送出（電腦、手機、網頁同一份）：開關關著照片不帶拍攝地點；開著把拍攝地點放回重畫好的照片', async () => {
  fakeCanvas(fixture('plain.webp'))
  for (const [name, type] of Object.entries(SOURCES)) {
    const blob = new Blob([fixture(name)], { type })
    const off = await imageFromBlob(blob, name, { keepLocation: async () => false })
    assertNoLocation(new Uint8Array(Buffer.from(off.data, 'base64')), `${name} 關著`)
    const on = await imageFromBlob(blob, name, { keepLocation: async () => true })
    assertHasLocation(new Uint8Array(Buffer.from(on.data, 'base64')), `${name} 開著`)
    assert.equal(on.name, off.name)
  }
})

test('#5998 選圖送出：照片本來沒有拍攝地點就不去問開關（截圖、標註都不多打一次後台）；問開關出錯一律不帶地點', async () => {
  fakeCanvas(fixture('plain.webp'))
  let asked = 0
  const plain = await imageFromBlob(new Blob([fixture('plain.webp')], { type: 'image/webp' }), 'shot', { keepLocation: async () => { asked++; return true } })
  assert.equal(asked, 0)
  assertNoLocation(new Uint8Array(Buffer.from(plain.data, 'base64')), '沒有地點的照片')
  const failed = await imageFromBlob(new Blob([fixture('gps-mm.jpg')], { type: 'image/jpeg' }), 'p', { keepLocation: async () => { throw new Error('連不上') } })
  assertNoLocation(new Uint8Array(Buffer.from(failed.data, 'base64')), '問不到開關')
})

test('#5998 預設的開關讀法：只有帳號設定明確回 true 才保留；讀不到、格式不對、出錯都不保留', async () => {
  const logs = []
  const of = v => photoLocationWanted({ api: { getAccountSecurity: async () => v }, log: (...a) => logs.push(a) })
  assert.equal(await of({ [PHOTO_LOCATION_KEY]: true }), true)
  for (const v of [{ [PHOTO_LOCATION_KEY]: false }, {}, null, { [PHOTO_LOCATION_KEY]: 'true' }, [true]]) assert.equal(await of(v), false, JSON.stringify(v))
  assert.equal(await photoLocationWanted({ api: { getAccountSecurity: async () => { throw new Error('boom') } }, log: (...a) => logs.push(a) }), false)
  assert.equal(logs.length, 1, '出錯寫進記錄')
  assert.equal(securityValue({ a: true }, 'a'), true)
  assert.equal(securityValue({ a: 1 }, 'a'), null)
})

function accountStore(initial) {
  const store = { ...initial }
  const sent = []
  const api = {
    status: async () => ({ signed_in: true }),
    getAccountSecurity: async () => ({ ...store }),
    setAccountSecurity: async (key, on) => { sent.push([key, on]); store[key] = on; return { ...store } },
  }
  return { api, sent, store }
}

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const toggleOf = m => m.findAll('button.asn-toggle[role=switch]').find(e => e.getAttribute('aria-label') === SECURITY_TEXT.photoLocation)

test('#5998 安全性頁「傳照片」一段標「全帳號」；在一台改了，另一台打開讀到同一個值（存在帳號層）', async () => {
  const shared = accountStore({ [PHOTO_LOCATION_KEY]: false })
  const pc = mountComponent(SecurityAccountPanel, { api: shared.api, editable: true })
  try {
    await settle(pc)
    const h = pc.find('.asn-sec-title')
    assert.equal(h.childNodes[0].textContent.trim(), SECURITY_TEXT.photoHead)
    assert.equal(h.querySelector('.asn-sec-aside').textContent, SECURITY_SCOPE_TEXT.account)
    assert.equal(toggleOf(pc).getAttribute('aria-checked'), 'false', '預設關')
    await pc.trigger(toggleOf(pc), 'click')
    await settle(pc)
    assert.deepEqual(shared.sent, [[PHOTO_LOCATION_KEY, true]])
    assert.equal(toggleOf(pc).getAttribute('aria-checked'), 'true')
  } finally { pc.unmount() }
  const phone = mountComponent(SecurityAccountPanel, { api: shared.api, editable: true })
  try {
    await settle(phone)
    assert.equal(toggleOf(phone).getAttribute('aria-checked'), 'true', '另一台讀到同一個值')
  } finally { phone.unmount() }
})

test('#5998 網頁只能看：開關變灰、寫去手機或電腦改，按了也不送；讀不到時變灰講白話；沒登入不顯示', async () => {
  const s = accountStore({ [PHOTO_LOCATION_KEY]: true })
  const web = mountComponent(SecurityAccountPanel, { api: s.api, editable: false })
  try {
    await settle(web)
    assert.equal(toggleOf(web).getAttribute('aria-checked'), 'true')
    assert.ok(toggleOf(web).disabled || toggleOf(web).getAttribute('aria-disabled') === 'true')
    await web.trigger(toggleOf(web), 'click')
    assert.deepEqual(s.sent, [])
    assert.ok(web.container.textContent.includes(ACCOUNT_SECURITY_TEXT.webOnly))
  } finally { web.unmount() }
  const unread = mountComponent(SecurityAccountPanel, { api: { status: async () => ({ signed_in: true }), getAccountSecurity: async () => null, setAccountSecurity: () => assert.fail() }, editable: true })
  try {
    await settle(unread)
    assert.ok(toggleOf(unread).disabled || toggleOf(unread).getAttribute('aria-disabled') === 'true')
    assert.ok(unread.container.textContent.includes(ACCOUNT_SECURITY_TEXT.unread))
  } finally { unread.unmount() }
  const out = mountComponent(SecurityAccountPanel, { api: { status: async () => ({ signed_in: false }), getAccountSecurity: () => assert.fail('沒登入不該讀') }, editable: true })
  try {
    await settle(out)
    assert.equal(toggleOf(out), undefined)
  } finally { out.unmount() }
})

test('#5998 開關狀態：後台存回來的值對不上算沒存成，畫面講白話、原文寫記錄', async () => {
  const logs = []
  const st = accountSecurityState(v => ({ value: v }), { api: { getAccountSecurity: async () => ({ [PHOTO_LOCATION_KEY]: false }), setAccountSecurity: async () => ({ [PHOTO_LOCATION_KEY]: false }) }, log: (...a) => logs.push(a) })
  await st.load()
  await st.toggle(PHOTO_LOCATION_KEY, true)
  assert.equal(st.values.value[PHOTO_LOCATION_KEY], false)
  assert.equal(st.msg.value, ACCOUNT_SECURITY_TEXT.saveFailed)
  assert.equal(logs.length, 1)
})

test('#5998 網頁版：讀開關走後台帳號設定、不帶修改欄位；改開關回不支援、不打後台', async () => {
  assert.equal(WEB_BACKEND_COMMANDS.auth_account_security_get.action, 'account_settings')
  assert.ok(WEB_UNSUPPORTED_COMMANDS.includes('auth_account_security_set'))
  const calls = []
  const reply = { ai_wake_limit: 20, security: { [PHOTO_LOCATION_KEY]: true } }
  const fetchFn = async (url, init = {}) => {
    calls.push([new URL(url).searchParams.get('action'), init.body])
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => reply, text: async () => JSON.stringify(reply) }
  }
  const store = new Map()
  const session = createWebSession({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) }, removeItem: k => { store.delete(k) } } })
  session.setToken('header.payload.secret-signature')
  const backend = createBackend({ base: 'https://relay.example/fn', session, fetchFn, log: () => {} })
  const h = createWebHost({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, backend, base: 'https://relay.example/fn', fetchFn })
  assert.deepEqual(await h.invoke('auth_account_security_get'), { [PHOTO_LOCATION_KEY]: true })
  assert.deepEqual(calls, [['account_settings', '{}']])
  await assert.rejects(() => h.invoke('auth_account_security_set', { key: PHOTO_LOCATION_KEY, on: false }))
  assert.equal(calls.length, 1)
})
