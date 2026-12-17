import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { androidBridge } from '../../ui/lib/mobile/mobile.mjs'
import { SHARE_FILE_NO_SUPPORT, SHARE_NO_SUPPORT, sharePhoto } from '../../ui/lib/photo/photo-inline.mjs'
import { createListPhotoApi } from '../../ui/pages/list/phone-photo.mjs'

const fetchFull = async () => ({ data_url: 'data:image/webp;base64,QUJD', mime: 'image/webp' })
const bridgeOf = shareFile => androidBridge({ AsnAndroid: { vibrate() {}, ...(shareFile && { shareFile }) } }, { log: () => {} })
const listApi = bridge => createListPhotoApi({ isPhone: true, desktop: null, phone: { fetch: fetchFull }, bridge })

test('#5045 外殼有分享檔案：網頁沒有分享功能也把檔名、類型、內容交給外殼', async () => {
  const got = []
  const api = listApi(bridgeOf((...a) => { got.push(a); return '{"ok":true}' }))
  await api.share('i', 'a.webp')
  assert.deepEqual(got, [['a.webp', 'image/webp', 'QUJD']])
})

test('#5045 外殼回失敗、回報看不懂、丟錯：都丟白話，不叫人去按「儲存」', async () => {
  for (const shareFile of [() => '{"error":"failed"}', () => '?', () => { throw new Error('boom') }]) {
    await assert.rejects(listApi(bridgeOf(shareFile)).share('i', 'a.webp'), e => /分享不出去/.test(e.message) && !/儲存/.test(e.message))
  }
})

test('#5045 外殼與網頁都不能分享：不給分享功能（鈕就不出）', () => {
  assert.equal(typeof globalThis.navigator?.share, 'undefined')
  assert.equal(listApi(bridgeOf(null)).share, undefined)
  assert.equal(listApi(null).share, undefined)
})

test('#5045 不支援的句子不叫人去按可能已經不在的「儲存」', async () => {
  for (const s of [SHARE_NO_SUPPORT, SHARE_FILE_NO_SUPPORT]) assert.doesNotMatch(s, /儲存/)
  await assert.rejects(sharePhoto({ fetchFull, id: 'i', name: 'a.webp', nav: {} }), { message: SHARE_NO_SUPPORT })
})

test('#5045 外殼的方法名字對得上，分享出去的檔有給讀取權限', () => {
  const kt = readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt', import.meta.url), 'utf8')
  const body = kt.slice(kt.indexOf('@JavascriptInterface fun shareFile('), kt.indexOf('@JavascriptInterface fun callStopListen('))
  assert.match(body, /fun shareFile\(fileName: String, mime: String, base64: String\): String/)
  assert.match(body, /FLAG_GRANT_READ_URI_PERMISSION/)
  assert.match(body, /\.fileprovider/)
})
