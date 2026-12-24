import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { stopIosFocusZoom } from '../../ui/shells/ios-viewport.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 }
const IPHONE_LINE = { ...IPHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.0.0' }
const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 }
const MAC = { ...IPAD, maxTouchPoints: 0 }
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', platform: 'Linux armv8l', maxTouchPoints: 5 }
const WINDOWS_TOUCH = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', platform: 'Win32', maxTouchPoints: 10 }
const PAGES = ['ui/pages/list/list.html', 'ui/pages/liff/liff.html']

const viewportAfter = (page, nav) => {
  const html = read(page), win = new Window()
  win.document.head.innerHTML = /<meta name="viewport"[^>]*>/.exec(html)[0]
  const meta = win.document.querySelector('meta[name="viewport"]'), before = meta.getAttribute('content')
  stopIosFocusZoom(win.document, nav); stopIosFocusZoom(win.document, nav)
  return [before, meta.getAttribute('content')]
}

test('#7142 iPhone、iPad 開網頁版與 LINE 入口：點輸入框不會自動放大，兩指放大沒有被關掉', () => {
  for (const page of PAGES) for (const nav of [IPHONE, IPHONE_LINE, IPAD]) {
    const [before, after] = viewportAfter(page, nav)
    assert.equal(after, `${before},maximum-scale=1`)
    assert.doesNotMatch(after, /user-scalable/)
  }
})

test('#7142 安卓、Mac、Windows 的 viewport 一字不動', () => {
  for (const page of PAGES) for (const nav of [ANDROID, MAC, WINDOWS_TOUCH, undefined]) {
    const [before, after] = viewportAfter(page, nav)
    assert.equal(after, before)
  }
})

test('#7142 網頁版與 LINE 入口開頁時都有套用', () => {
  for (const p of ['ui/lib/web/web-boot.mjs', 'ui/pages/liff/liff.js']) assert.match(jsSource(p), /^\s*stopIosFocusZoom\(\)$/m, p)
})

test('#7142 整頁高度跟著瀏覽器工具列走，不認得的舊瀏覽器退回原本的高度', () => {
  const css = read('ui/themes/base/style.css')
  const win = /^\.win\{([^}]*)\}/m.exec(css)[1]
  assert.ok(win.indexOf('height:100vh') >= 0 && win.indexOf('height:100vh') < win.indexOf('height:100dvh'))
  for (const [, rule] of css.matchAll(/\{([^}]*100vh[^}]*)\}/g)) assert.match(rule, /100dvh/)
})
