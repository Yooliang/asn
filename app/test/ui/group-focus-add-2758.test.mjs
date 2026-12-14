import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

test('focusAdd 開啟成員與設定時捲到加人區且標題有高亮樣式（#2758）', () => {
  const sheet = read('../../ui/lib/rooms/group-sheet.mjs')
  const css = read('../../ui/themes/base/group.css')
  assert.match(sheet, /<h3 class="gs-h" ref="addHead" :class="\{ 'gs-focus': s\.focusAdd \}">加我的另一個 AI<\/h3>/)
  assert.match(sheet, /watch\(\(\) => \[s\.view, s\.focusAdd\], \(\[view, focusAdd\]\) => \{/)
  assert.match(sheet, /if \(view === 'manage' && focusAdd\) nextTick\(\(\) => addHead\.value\?\.scrollIntoView\(\{ block: 'start' \}\)\)/)
  assert.match(css, /\.gs-h\.gs-focus\{[^}]*background:[^}]*scroll-margin-top:/)
})

test('設計文件寫現況入口，不再寫群組設定頁勾選（#2758）', () => {
  const doc = read('../../../docs/design/HUMANS-AND-GROUPS.md')
  assert.doesNotMatch(doc, /群組設定頁「我的夥伴」勾選/)
  assert.match(doc, /群組對話標頭「⋯」選「加我的另一個 AI」/)
})
