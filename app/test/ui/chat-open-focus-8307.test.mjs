import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { focusComposeNow, focusComposeOnOpen } from '../../ui/lib/chat/chatpane/focus.mjs'

// #8307 手機網頁版一進對話鍵盤自己升起：開對話的掛載自動聚焦在觸控裝置要跳過，電腦版照舊。
const box = () => { let n = 0; return { el: { value: { focus: () => { n++ } } }, count: () => n } }
const win = ({ input, coarse } = {}) => ({
  document: { documentElement: { dataset: input ? { input } : {} } },
  matchMedia: q => ({ matches: q === '(pointer: coarse)' && coarse === true }),
})

test('#8307 觸控裝置開對話不自動聚焦（平台屬性 data-input=touch）', () => {
  const b = box()
  assert.equal(focusComposeOnOpen(b.el, win({ input: 'touch' })), false)
  assert.equal(b.count(), 0)
})

test('#8307 觸控瀏覽器屬性還沒寫上時，粗指標（pointer: coarse）也不自動聚焦', () => {
  const b = box()
  assert.equal(focusComposeOnOpen(b.el, win({ coarse: true })), false)
  assert.equal(b.count(), 0)
})

test('#8307 電腦版開對話照舊聚焦（data-input=pointer、細指標）', () => {
  const b = box()
  assert.equal(focusComposeOnOpen(b.el, win({ input: 'pointer', coarse: false })), true)
  assert.equal(b.count(), 1)
})

test('#8307 沒有平台資訊時照舊聚焦，不擋電腦版', () => {
  const b = box()
  assert.equal(focusComposeOnOpen(b.el, {}), true)
  assert.equal(b.count(), 1)
  const empty = { value: null }
  assert.equal(focusComposeOnOpen(empty, win({ input: 'pointer' })), false)
})

test('#8307 使用者操作後的聚焦不變：focusComposeNow 在觸控裝置照樣聚焦', () => {
  const b = box()
  focusComposeNow(b.el)
  assert.equal(b.count(), 1)
})

test('#8307 pane-talk 掛載自動聚焦走 focusComposeOnOpen，其餘聚焦仍走 focusCompose', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/chat/chatpane/pane-talk.mjs', import.meta.url), 'utf8')
  assert.match(src, /const takeCompose = \(\) => \{ if \(props\.active\) focusComposeOnOpen\(composeEl\) \}/)
  assert.doesNotMatch(src, /focusComposeNow/)
  assert.match(src, /focusCompose\(composeEl\)/)
})
