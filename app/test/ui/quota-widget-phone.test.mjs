import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { spacedPath, vendorFiles } from '../../../ci/gen-android-vendor-icons.mjs'

const MAIN = new URL('../../src-tauri/gen/android/app/src/main/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, MAIN), 'utf8')
const kt = n => read(`java/tw/yooliang/asn/${n}.kt`)

const phone = first => {
  const win = { AsnAndroid: { vibrate() {}, takeOpenPage: () => first } }
  bindShellEvents(win, createEventHub())
  const pages = []
  androidBridge(win).openPage(p => pages.push(p))
  return { win, pages }
}

test('點小工具打開 ASN：App 還沒開就先問外殼要去哪一頁，已經開著就聽外殼的通知', () => {
  const cold = phone('accounts')
  assert.deepEqual(cold.pages, ['accounts'])
  const warm = phone('')
  assert.deepEqual(warm.pages, [])
  warm.win.__asnOpenEvent('{"page":"accounts"}')
  assert.deepEqual(warm.pages, ['accounts'])
  assert.equal(androidBridge({ AsnAndroid: { vibrate() {} } }).openPage, undefined)
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(list, /phoneShell\?\.openPage\?\.\(page => \{ if \(page === 'accounts'\)/)
})

test('小工具全部在自己的程序裡跑，不和開著的 ASN 搶同一份執行環境', () => {
  const manifest = read('AndroidManifest.xml')
  for (const name of ['QuotaBigWidget', 'QuotaStripWidget', 'QuotaSmallWidget', 'QuotaPickActivity', 'QuotaWidgetJob']) {
    const tag = new RegExp(`<(?:receiver|activity|service)\\s[^>]*android:name="\\.${name}"[^>]*>`).exec(manifest)?.[0] ?? ''
    assert.match(tag, /android:process=":widget"/, name)
  }
  for (const f of ['MainActivity', 'AsnBridge']) assert.doesNotMatch(kt(f), /WidgetCore/, `${f} 在 ASN 本身的程序裡，不准叫小工具的 Rust`)
})

test('外殼叫的名字和 Rust 交出來的一樣', () => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/android/widget_jni.rs', import.meta.url), 'utf8')
  const natives = [...kt('WidgetCore').matchAll(/external fun (\w+)/g)].map(m => m[1]).sort()
  assert.deepEqual([...rust.matchAll(/Java_tw_yooliang_asn_WidgetCore_(\w+)/g)].map(m => m[1]).sort(), natives)
  assert.match(fs.readFileSync(new URL('../../proguard-rules.pro', MAIN), 'utf8'), /-keep class tw\.yooliang\.asn\.WidgetCore \{ \*; \}/)
})

test('畫面上的字都由共用的那一份來，外殼的程式不另外寫', () => {
  for (const f of ['QuotaDraw', 'QuotaWidgets', 'QuotaPickActivity', 'QuotaFit']) {
    const text = kt(f).replace(/[，／]/g, '')
    assert.doesNotMatch(text, /[\u4e00-\u9fff]/, f)
  }
  assert.doesNotMatch(read('res/values/quota_widget.xml'), /使用中/)
})

test('安卓的廠牌圖示和 ASN 裡用的是同一份', () => {
  for (const [file, bytes] of vendorFiles()) assert.ok(fs.readFileSync(new URL(`res/${file}`, MAIN)).equals(bytes), `${file} 過期了，跑 node ci/gen-android-vendor-icons.mjs`)
})

test('壓縮過的圓弧旗標拆開來，安卓才讀得對', () => {
  assert.equal(spacedPath('M4.7 15.9l4.72-2.6a14.1 14.1 0 01-4.45-3.001.5.5 0 00-.9 0z'), 'M4.7,15.9 l4.72,-2.6 a14.1,14.1,0,0,1,-4.45,-3.001 a0.5,0.5,0,0,0,-0.9,0 z')
  assert.equal(spacedPath('m1 2 3 4'), 'm1,2 l3,4')
})

test('亮色和暗色的顏色名字一樣多', () => {
  const names = dir => [...read(`res/${dir}/quota_widget_colors.xml`).matchAll(/name="(\w+)"/g)].map(m => m[1])
  assert.deepEqual(names('values'), names('values-night'))
})
