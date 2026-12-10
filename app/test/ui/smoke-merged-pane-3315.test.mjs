import test from 'node:test'
import assert from 'node:assert/strict'
import probe from '../smoke/probes/mergedNarrowPane.mjs'
import { INPUT_MIN_W } from '../../ui/lib/roster/merge.mjs'

const lineOf = mark => probe.source({ mergedNarrowPane: 'narrow' }).split('\n').find(l => l.includes(mark))
const rect = value => ({ textContent: '字', getBoundingClientRect: () => value })
const passes = (mark, scope) => new Function(...Object.keys(scope), `${lineOf(mark)}\n  return { ok: true }`)(...Object.values(scope)).ok

test('_3315_輸入框窄幾像素放行_擠到十幾像素照擋', () => {
  const check = width => passes('輸入框被擠到只剩', { input: () => rect({ width }) })
  assert.equal(check(INPUT_MIN_W - 0.5), true)
  assert.equal(check(INPUT_MIN_W - 4), true)
  assert.equal(check(INPUT_MIN_W - 5), false)
  assert.equal(check(16), false)
})

test('_3315_超出右欄幾像素放行_超出更多照擋', () => {
  const inside = new Function('pane', `${lineOf('const inside =')}\n  return inside`)(() => rect({ right: 500 }))
  assert.equal(inside(rect({ right: 504 })), true)
  assert.equal(inside(rect({ right: 505 })), false)
})

test('_3315_說明文字與頭像風格那一列也容幾像素', () => {
  const sub = width => passes('說明文字被擠成窄條', { sub: rect({ width }), em: 12 })
  assert.equal(sub(56), true)
  assert.equal(sub(55), false)
  const label = right => passes('字被按鈕蓋掉', { label: rect({ right }), box: { right: 300 } })
  assert.equal(label(304), true)
  assert.equal(label(305), false)
})
