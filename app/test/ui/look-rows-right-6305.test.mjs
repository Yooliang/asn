import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
const parts = fs.readFileSync(new URL('../../ui/parts/parts.css', import.meta.url), 'utf8')
const rules = sel => css.split('\n').map(l => l.trim()).filter(l => l.startsWith(sel + '{'))

test('#6305 外觀頁的分段鈕靠列尾，跟其他設定頁的列一樣選項在右', () => {
  assert.match(parts, /\.asn-row-ctl\{[^}]*justify-content:flex-end;[^}]*margin-left:auto/, '前提：其他頁的列把控制項推到右邊')
  const seg = rules('.asn-look-opt .asn-segmented')
  assert.ok(seg.includes('.asn-look-opt .asn-segmented{grid-column:3;grid-row:1;justify-self:end}'), '寬版：分段鈕在最後一欄並靠右')
  assert.ok(!seg.some(l => /justify-self:start/.test(l)), '不再緊貼名稱欄')
})

test('#6305 窄欄照舊整組撐滿，名稱與說明鈕仍在左', () => {
  assert.ok(rules('.asn-look-opt .asn-segmented').includes('.asn-look-opt .asn-segmented{display:flex;box-sizing:border-box;width:100%}'))
  assert.ok(css.includes('.asn-look-opt-lab{grid-column:1;grid-row:1;justify-self:start}'))
  assert.match(css, /\.asn-look-opt \.asn-help\{grid-column:2;grid-row:1;justify-self:start;/)
})
