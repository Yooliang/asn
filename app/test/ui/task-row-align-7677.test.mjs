import test from 'node:test'
import assert from 'node:assert/strict'
import { styleCss } from '../helpers/ui-css.mjs'

test('#7677 工作管理員每一列的字跟左右的箭頭、按鈕對齊', () => {
  assert.match(styleCss().match(/^\.tm-main\{[^}]*\}/m)[0], /align-self:center/)
})
