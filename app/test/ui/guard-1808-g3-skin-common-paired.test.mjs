import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { splitTop } from '../skin-css.mjs'
const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MODERN = ':root[data-skin="modern"] '
const LINE = ':root[data-skin="line"] '
const LINE_ONLY_OK = ['.asn-acct']
test('#1808 第 3 組：skin-common.css 每條規則都同時限定 modern 與 line，不漏到 Aero、不只改一邊', () => {
  const css = read('ui/themes/shared/skin-common.css').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(css, /@/, '不寫 @ 規則：包在裡面的選擇器下面的檢查抓不到')
  const rules = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => m[1].trim()).filter(Boolean)
  assert.ok(rules.length > 150, `規則數 ${rules.length}`)
  for (const sel of rules) {
    const parts = splitTop(sel)
    const modern = parts.filter(p => p.startsWith(MODERN)).map(p => p.slice(MODERN.length))
    const line = parts.filter(p => p.startsWith(LINE)).map(p => p.slice(LINE.length))
    const other = parts.filter(p => !p.startsWith(MODERN) && !p.startsWith(LINE))
    assert.deepEqual(other, [], `沒有限定外觀、會漏到 Aero：${sel.slice(0, 120)}`)
    const linePaired = line.filter(x => modern.includes(x))
    const lineOnly = line.filter(x => !modern.includes(x))
    assert.deepEqual(modern.filter(x => !line.includes(x)), [], `只有 modern、line 漏了：${sel.slice(0, 120)}`)
    assert.ok(linePaired.length > 0 || lineOnly.every(x => LINE_ONLY_OK.includes(x)), `只有 line、modern 漏了：${sel.slice(0, 120)}`)
    for (const x of lineOnly) assert.ok(LINE_ONLY_OK.includes(x), `line 專屬規則要登記在 LINE_ONLY_OK 並說明：${x}`)
  }
})
test('#1808 第 3 組：skin-common.css 載入順序在 base 之後、modern 與 line 之前，九個頁面一致', () => {
  for (const page of ['list', 'chat', 'panel', 'toast', 'login', 'onboard', 'askpass', 'setup-progress', 'quota-widget']) {
    const html = read(`ui/pages/${page}/${page}.html`)
    const base = html.indexOf('href="../../themes/base/style.css"')
    const common = html.indexOf('href="../../themes/shared/skin-common.css"')
    const modern = html.indexOf('href="../../themes/modern/modern.css"')
    const line = html.indexOf('href="../../themes/line/line.css"')
    const boot = html.indexOf('src="../../themes/skin-boot.js"')
    assert.ok(base > 0 && common > base && modern > common && line > modern && boot > line, `${page}.html：base < skin-common < modern < line < skin-boot`)
  }
})
