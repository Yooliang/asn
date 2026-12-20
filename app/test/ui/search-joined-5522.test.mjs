import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ONLY_ALL_LABEL, ONLY_VIEW_ARIA, onlyEmptyText, searchEmptyText } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import * as frame from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { AsnSelect } from '../../ui/parts/setting-parts.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('pages/list/list.html')
const searchRow = () => {
  const from = html.indexOf('<div class="search">')
  return html.slice(from, html.indexOf('<ptr-zone', from))
}
const searchBox = () => {
  const row = searchRow(), from = row.indexOf('<span class="search-box"')
  return row.slice(from, row.indexOf('</span>', from))
}
const SHOW = "paneOnly !== '' && onlyOptions.length"

test('#5522 夥伴頁搜尋列不再有「只看」可見文字，也不再用 label 包一層', () => {
  const row = searchRow()
  assert.ok(row.includes('<span class="search-box"'), '找不到夥伴頁搜尋列')
  const visible = row.replace(/<[^>]*>/g, ' ')
  assert.doesNotMatch(visible, /只看/, '搜尋列畫面上不寫「只看」')
  assert.doesNotMatch(row, /<label class="only-view"/, '設備下拉不再包在帶字的 label 裡')
  assert.equal(frame.ONLY_VIEW_LABEL, undefined, '「只看」字樣的常數已拿掉')
  assert.doesNotMatch(read('pages/list/list.js'), /ONLY_VIEW_LABEL/)
})

test('#5522 設備下拉在搜尋框左邊、和輸入框同一個外框，只在下拉出現時才併框', () => {
  const box = searchBox()
  const select = box.indexOf('<asn-select class="only-view"'), input = box.indexOf('<input ref="searchInput"')
  assert.ok(select > 0, '設備下拉要在 .search-box 外框裡')
  assert.ok(input > select, '設備下拉要排在搜尋輸入框前面（左邊）')
  assert.ok(box.startsWith(`<span class="search-box" :class="{ joined: ${SHOW} }">`), '併框的條件要和下拉顯示的條件一樣')
  assert.ok(box.includes(`v-if="${SHOW}"`), '下拉顯示條件不變：窄版、有選項才出現')
  assert.doesNotMatch(searchRow().slice(searchRow().indexOf('</span>')), /asn-select/, '搜尋框後面不再有另一個下拉')
})

test('#5522 設備下拉拿掉可見文字後仍有可讀的名稱', () => {
  assert.match(searchBox(), /<asn-select class="only-view"[^>]*:label="ONLY_VIEW_ARIA"/)
  assert.match(read('pages/list/list.js'), /ONLY_VIEW_ARIA[,\s]/)
  assert.ok(typeof ONLY_VIEW_ARIA === 'string' && ONLY_VIEW_ARIA.trim().length >= 2, '名稱不能是空的')
  const m = mountComponent(AsnSelect, { class: 'only-view', modelValue: '', options: [{ value: '', label: ONLY_ALL_LABEL }, { value: 'R', label: '書房電腦' }], label: ONLY_VIEW_ARIA })
  try {
    const el = m.find('select.only-view')
    assert.ok(el, '下拉要掛上 only-view')
    assert.equal(el.getAttribute('aria-label'), ONLY_VIEW_ARIA)
  } finally { m.unmount() }
})

test('#5522 空清單提示不再叫使用者找「只看」，改指搜尋框左邊的選單', () => {
  for (const text of [onlyEmptyText('書房電腦'), searchEmptyText('書房電腦')]) {
    assert.doesNotMatch(text, /只看/)
    assert.match(text, /搜尋框左邊的選單選「全部」/)
  }
  assert.equal(searchEmptyText(''), '沒有符合的聯絡人。')
})

test('#5522 併框：外框接手邊框與圓角，下拉與輸入框本身不畫框，中間只留一條分隔線；選了某台只改字色', () => {
  const css = read('themes/base/style.css')
  assert.match(css, /\.search-box\.joined\{[^}]*border:1px solid[^}]*\}/)
  assert.match(css, /\.search-box\.joined input,\.search-box\.joined \.only-view\{border:0;border-radius:0;background:transparent\}/)
  assert.match(css, /\.search-box\.joined \.only-view\{[^}]*border-right:1px solid[^}]*\}/)
  assert.match(css, /\.search-box\.joined \.only-view\.on\{color:var\(--btn-primary-line\);font-weight:600\}/)
  assert.doesNotMatch(css, /\.only-view\.on[^{]*\{[^}]*background:var\(--btn-primary-bg\)/, '選了某台不再整顆變主色')
  const shell = read('parts/style-shell.css')
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.search-box\.joined\{min-height:44px;border-radius:22px\}/)
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.search-box\.joined input\{min-height:0;border-radius:0;/)
  const modern = read('themes/modern/modern.css')
  assert.match(modern, /:root\[data-skin="modern"\] \.search-box\.joined input\{height:auto;border:0;border-radius:0;background:transparent\}/)
})

test('#5522 併框：焦點框畫在外框、順著外框圓角，內層輸入框與下拉不另畫直角焦點框', () => {
  const css = read('themes/base/style.css')
  assert.match(css, /\.search-box\.joined:focus-within\{outline:2px solid;outline-offset:1px\}/)
  assert.match(css, /\.search-box\.joined input:focus-visible,\.search-box\.joined \.only-view:focus-visible\{outline:0\}/)
  assert.match(css, /\.search-box\.joined:focus-within\{outline-color:var\(--accent\)\}/)
})
