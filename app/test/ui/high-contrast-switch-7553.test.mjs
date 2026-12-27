import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const forced = css => [...css.matchAll(/@media \(forced-colors: active\)\{\n([\s\S]*?)\n\}/g)].map(m => m[1]).join('\n')
const rule = (css, sel) => css.split('\n').map(l => l.trim()).find(l => l.startsWith(sel + '{')) ?? ''

test('#7553 高對比：開關的開與關用不同的系統色，滑塊看得見', () => {
  const css = forced(read('parts/parts.css'))
  assert.match(rule(css, '.asn-toggle-track'), /outline:1px solid ButtonText;.*background:ButtonFace/)
  assert.match(rule(css, '.asn-toggle-knob'), /background:ButtonText/)
  assert.match(rule(css, '.asn-toggle.is-on .asn-toggle-track'), /background:Highlight\}/)
  assert.match(rule(css, '.asn-toggle.is-on .asn-toggle-knob'), /background:HighlightText\}/)
  assert.match(rule(css, '.asn-toggle.is-disabled .asn-toggle-track'), /outline-color:GrayText/)
})

test('#7553 高對比：外框畫在開關裡面，不佔位置，大小與滑塊位置不變', () => {
  assert.match(rule(forced(read('parts/parts.css')), '.asn-toggle-track'), /outline-offset:-1px/)
})

test('#7553 高對比：幾選一選中的那一格用系統的選取色', () => {
  assert.match(rule(forced(read('themes/base/kit.css')), '.asn-segmented .asn-seg.is-on'), /background:Highlight;color:HighlightText/)
})
