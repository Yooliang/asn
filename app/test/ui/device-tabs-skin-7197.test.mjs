import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/themes/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const SEL = '.dv-tabs .asn-btn[aria-pressed="true"]'

test('#7197 設備詳情分頁鈕選中時：現代與清新跟著自己的強調色，不沿用標準外觀的藍色漸層', () => {
  assert.match(read('base/shared-look.css'), /\.dv-tabs \.asn-btn\[aria-pressed="true"\]\{[^}]*linear-gradient/, '前提：共用樣式把漸層寫死')
  const line = read('shared/skin-common.css').split('\n').find(l => l.startsWith(`:root[data-skin="modern"] ${SEL},:root[data-skin="line"] ${SEL}{`))
  assert.ok(line, '兩種外觀都要蓋掉')
  const on = /\.asn-seg\.is-on\{background:(color-mix\([^;]+\));color:(var\([^;]+\))/.exec(read('base/kit.css'))
  assert.ok(line.includes(`background:${on[1]}`) && line.includes(`color:${on[2]}`), '跟分段按鈕選中時同一組顏色')
})
