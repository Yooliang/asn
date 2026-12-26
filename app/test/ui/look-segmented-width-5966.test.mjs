import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { GROUP_DIMS } from '../../ui/lib/roster/dims.mjs'

const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
const kit = fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')
const MARK = '.asn-look-opt .asn-segmented{grid-column:1/-1'
const at = css.lastIndexOf('@container (max-width:', css.indexOf(MARK))
const narrow = css.slice(at, css.indexOf('.asn-look-shot{'))

test('#5966 窄欄切換點：寬欄放得下一排五顆（分組依有五個選項）（每顆最小寬加標籤欄）才用並排，比它窄就整組撐滿；中間沒有會折成兩排的寬度', () => {
  const limit = Number(/^@container \(max-width:(\d+)px\)/.exec(narrow)[1])
  const minSeg = 4 * 24 - 4
  const most = GROUP_DIMS.length
  assert.equal(most, 5)
  const labelCol = 4 * 24 - 8
  const wide = 16 + labelCol + 12 + most * (minSeg - 1) + 3
  assert.match(kit, /\.asn-segmented \.asn-seg\{min-width:calc\(var\(--sp-5\)\*4 - var\(--sp-1\)\)/)
  assert.match(css, /\.asn-look-opt,\.asn-look-prev\{display:grid;grid-template-columns:calc\(var\(--sp-5\)\*4 - var\(--sp-2\)\) minmax\(0,1fr\);column-gap:var\(--sp-3\);[^}]*padding:var\(--sp-1\) 0 var\(--sp-1\) var\(--sp-4\)/)
  assert.ok(limit + 1 >= wide, `切換點 ${limit}px 要不小於五顆並排需要的 ${wide}px，否則中間寬度會折成兩排`)
})

test('#5966 窄欄外觀頁每一組按鈕都撐滿同一個總寬、組內每顆等寬（不限顆數）', () => {
  assert.match(narrow, /\.asn-look-opt \.asn-segmented\{display:flex;box-sizing:border-box;width:100%\}/)
  assert.match(narrow, /\.asn-look-opt \.asn-segmented \.asn-seg\{flex:1 1 0;min-width:0\}/)
  assert.doesNotMatch(narrow, /:has\(>:nth-child/)
})

test('#5966 只動外觀頁：共用元件的預設最小寬不變，撐滿規則都掛在外觀頁的列底下', () => {
  assert.match(kit, /\.asn-segmented\{display:inline-flex;flex-wrap:wrap;/)
  for (const line of narrow.split('\n').filter(l => l.includes('.asn-seg') && l.includes('flex:1'))) assert.ok(line.trim().startsWith('.asn-look-opt '), line)
})

test('#5966 寬欄時分頁依的四顆和分組依的前四顆上下對齊：分頁依右邊讓出一顆的寬；窄欄不讓', () => {
  assert.match(css, /\.asn-look-opt\.is-tab-dim \.asn-segmented\{position:relative;right:calc\(var\(--sp-5\)\*4 - var\(--sp-1\) - 1px\)\}/)
  assert.match(narrow, /\.asn-look-opt\.is-tab-dim \.asn-segmented\{right:0\}/)
  assert.match(fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8'), /'is-tab-dim': o\.key === 'tabDim'/)
})
