import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { inScrollableX, SCROLLX_SELECTOR } from '../../ui/lib/core/swipe-pager.mjs'

// 假元素：closest 只在選擇器符合時回自己
const el = (wide, sel = SCROLLX_SELECTOR) => ({ closest: s => (s === sel ? { scrollWidth: wide ? 900 : 300, clientWidth: 300 } : null) })

test('寬到需要橫向捲的表格或程式碼：在上面滑不換頁', () => {
  assert.equal(inScrollableX(el(true)), true)
})

test('沒有溢出的表格、不在表格裡、空值：照常可換頁', () => {
  assert.equal(inScrollableX(el(false)), false)
  assert.equal(inScrollableX({ closest: () => null }), false)
  assert.equal(inScrollableX(null), false)
})

test('接線守門：手機滑動起手會先問 inScrollableX；樣式有 md-tablewrap 橫向捲動', () => {
  assert.match(fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8'), /\.md-tablewrap\{[^}]*overflow-x:auto/)
})

import { createSwipePager } from '../../ui/lib/core/swipe-pager.mjs'

const wakeRow = ({ scrollWidth, clientWidth }) => {
  const tags = { scrollWidth, clientWidth, closest: s => (s.split(',').map(x => x.trim()).includes('.wake-tags') ? tags : null) }
  const row = { closest: s => (s === '.m-act' ? row : null), querySelector: s => (s.split(',').map(x => x.trim()).includes('.wake-tags') ? tags : null) }
  const reply = { closest: s => (s === '.m-act' ? row : null) }
  const tag = { closest: s => (s.split(',').map(x => x.trim()).includes('.wake-tags') ? tags : s === '.m-act' ? row : null) }
  return { tags, row, reply, tag }
}

test('#3785 叫醒順序列寬到需要捲：手指落在標籤、列本身或回覆鈕上都不換頁（模擬觸控回報的起點常是外層列）', () => {
  const w = wakeRow({ scrollWidth: 1242, clientWidth: 156 })
  assert.equal(inScrollableX(w.tag), true)
  assert.equal(inScrollableX(w.row), true)
  assert.equal(inScrollableX(w.reply), true)
})

test('#3785 叫醒順序列沒溢出：照常可換頁', () => {
  const w = wakeRow({ scrollWidth: 156, clientWidth: 156 })
  assert.equal(inScrollableX(w.tag), false)
  assert.equal(inScrollableX(w.row), false)
})

const touch = (target, x, y) => ({ touches: [{ clientX: x, clientY: y }], target, cancelable: true, preventDefault() {} })
const pager = () => {
  const state = {}, commits = []
  const p = createSwipePager({ state, index: () => 1, count: () => 4, commit: t => commits.push(t), env: { width: () => 360, selection: () => '' } })
  return { state, commits, p }
}

test('#3785 在很長的叫醒順序列上真的左滑一段：不接手、不換頁；列沒溢出時同樣的滑動才換頁', () => {
  const long = wakeRow({ scrollWidth: 1242, clientWidth: 156 })
  const a = pager()
  a.p.start(touch(long.row, 300, 400), 'touch'); a.p.move(touch(long.row, 120, 402)); a.p.end()
  assert.equal(a.state.mode, '')
  assert.deepEqual(a.commits, [])
  const short = wakeRow({ scrollWidth: 156, clientWidth: 156 })
  const b = pager()
  b.p.start(touch(short.row, 300, 400), 'touch'); b.p.move(touch(short.row, 120, 402)); b.p.end()
  assert.deepEqual(b.commits, [2])
})

test('#3785 叫醒順序列在可橫捲元件的清單裡', () => {
  assert.match(SCROLLX_SELECTOR, /\.wake-tags/)
})

const outside = at => ({ closest: () => null, at })
const pagerAt = at => {
  const state = {}, commits = []
  const p = createSwipePager({ state, index: () => 1, count: () => 4, commit: t => commits.push(t), env: { width: () => 360, selection: () => '', ...(at ? { at } : {}) } })
  return { state, commits, p }
}
const swipeLeft = (c, target) => { c.p.start(touch(target, 300, 400), 'touch'); c.p.move(touch(target, 120, 402)); c.p.end() }
const body = { closest: () => null }

test('#3785 起點回報成列外的鄰近元素、座標卻落在叫醒列內：列溢出時不接手也不換頁', () => {
  const long = wakeRow({ scrollWidth: 1242, clientWidth: 156 })
  const calls = []
  const a = pagerAt((x, y) => { calls.push([x, y]); return long.tag })
  swipeLeft(a, body)
  assert.equal(a.state.mode, '')
  assert.deepEqual(a.commits, [])
  assert.deepEqual(calls, [[300, 400]])
})

test('#3785 座標落在叫醒列內但列沒溢出：照常換頁', () => {
  const short = wakeRow({ scrollWidth: 156, clientWidth: 156 })
  const b = pagerAt(() => short.tag)
  swipeLeft(b, body)
  assert.deepEqual(b.commits, [2])
})

test('#3785 查座標回 null、丟例外、env 沒有這個函式：退回只看起點，手勢照常', () => {
  for (const at of [() => null, () => undefined, () => { throw new Error('x') }, undefined]) {
    const c = pagerAt(at)
    swipeLeft(c, body)
    assert.deepEqual(c.commits, [2])
  }
})

test('#3785 預設的查座標：用起點元素所屬的文件查；座標不是有限數就不查、退回只看起點', () => {
  globalThis.window = { innerWidth: 360 }
  try {
    const long = wakeRow({ scrollWidth: 1242, clientWidth: 156 })
    const calls = []
    const target = { closest: () => null, ownerDocument: { elementFromPoint: (x, y) => { calls.push([x, y]); return long.tag } } }
    const state = {}
    const p = createSwipePager({ state, index: () => 1, count: () => 4, commit() {} })
    p.start(touch(target, 300, 400), 'touch')
    assert.deepEqual(calls, [[300, 400]])
    assert.equal(state.mode, '')
    p.start(touch(target, 300, NaN), 'touch')
    assert.deepEqual(calls, [[300, 400]])
    assert.equal(state.mode, 'touch')
  } finally { delete globalThis.window }
})
