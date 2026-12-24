import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { stopIosFocusZoom } from '../../ui/shells/platform-attrs.mjs'

const ui = rel => fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'ui', rel), 'utf8')
const viewportOf = html => /<meta name="viewport" content="([^"]+)">/.exec(html)?.[1]
const docOf = content => { const meta = { content }; return { meta, querySelector: q => (q === 'meta[name="viewport"]' ? meta : null) } }
const ios = { supports: (k, v) => k === '-webkit-touch-callout' && v === 'none' }
const other = { supports: () => false }

test('#7142 iPhone 點輸入框不放大：兩個頁面的 viewport 都只在 iOS 加 maximum-scale=1，重跑不重複加', () => {
  for (const page of ['pages/list/list.html', 'pages/liff/liff.html']) {
    const base = viewportOf(ui(page))
    assert.ok(base && !/maximum-scale|user-scalable/.test(base), `${page} 原本不鎖縮放`)
    const phone = docOf(base)
    assert.equal(stopIosFocusZoom(phone, ios), true)
    assert.equal(phone.meta.content, `${base},maximum-scale=1`)
    assert.equal(stopIosFocusZoom(phone, ios), false)
    assert.equal(phone.meta.content, `${base},maximum-scale=1`)
    const android = docOf(base)
    assert.equal(stopIosFocusZoom(android, other), false)
    assert.equal(android.meta.content, base, '安卓與電腦照舊可以縮放')
  }
  assert.equal(stopIosFocusZoom({ querySelector: () => null }, ios), false)
  assert.equal(stopIosFocusZoom(docOf('x'), undefined), false)
})

test('#7142 網頁版只在是網頁時處理，LINE 入口在畫面掛上之前處理', () => {
  assert.match(ui('pages/list/boot.mjs'), /^if \(isWeb\) stopIosFocusZoom\(\)$/m)
  const liff = ui('pages/liff/liff.js')
  assert.ok(liff.indexOf('\nstopIosFocusZoom()') > 0 && liff.indexOf('\nstopIosFocusZoom()') < liff.indexOf('\nmountLiff('))
})

test('#7142 整個畫面的高度跟著看得見的範圍走：100vh 後面接 100dvh', () => {
  const css = ui('themes/base/style.css')
  assert.match(css, /\.win\{[^}]*height:100vh;height:100dvh;/)
})
