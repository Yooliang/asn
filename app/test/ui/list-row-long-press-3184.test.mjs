import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRowPress, rowPressBind } from '../../ui/lib/roster/row-press.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

function fakeTimers() {
  let now = 0
  let pending = null
  return {
    now: () => now,
    setTimer: (f, t) => { pending = { f, at: now + t }; return 1 },
    clearTimer: () => { pending = null },
    advance: ms => {
      now += ms
      if (pending && now >= pending.at) { const { f } = pending; pending = null; f() }
    },
  }
}

test('#3184 長按觸發時把手指位置交給選單，選單才開在按住的地方', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: (id, at) => hits.push([id, at]) })
  p.down('A/x', { pointerType: 'touch', clientX: 120, clientY: 340 })
  clk.advance(500)
  assert.deepEqual(hits, [['A/x', { clientX: 120, clientY: 340 }]])
})

test('#3184 系統送來的 contextmenu（滑鼠右鍵）也帶位置，且不和長按重複開', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: (id, at) => hits.push([id, at]) })
  const bind = rowPressBind(p, 'A/x')
  let prevented = false
  bind.onContextmenu({ clientX: 30, clientY: 40, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.deepEqual(hits, [['A/x', { clientX: 30, clientY: 40 }]])
  clk.advance(900)
  p.down('A/x', { pointerType: 'touch', clientX: 50, clientY: 60 })
  clk.advance(500)
  bind.onContextmenu({ clientX: 50, clientY: 60, preventDefault: () => {} })
  assert.deepEqual(hits, [
    ['A/x', { clientX: 30, clientY: 40 }],
    ['A/x', { clientX: 50, clientY: 60 }],
  ], '長按已開過，緊接著的 contextmenu 不重複開')
})

test('#3184 右鍵開選單後立刻點列不被吞，短時間內再右鍵一次也開', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: (id, at) => hits.push([id, at]) })
  const bind = rowPressBind(p, 'A/x')
  bind.onPointerdown({ pointerType: 'mouse', clientX: 30, clientY: 40 })
  bind.onPointerup()
  bind.onContextmenu({ clientX: 30, clientY: 40, preventDefault: () => {} })
  assert.equal(hits.length, 1, '右鍵開選單')
  let stopped = false
  bind.onClickCapture({ stopImmediatePropagation: () => { stopped = true }, preventDefault: () => {} })
  assert.equal(stopped, false, '選單收掉後點列進對話，不被長按守門吞掉')
  clk.advance(100)
  bind.onContextmenu({ clientX: 32, clientY: 42, preventDefault: () => {} })
  assert.equal(hits.length, 2, '再右鍵一次照樣開，不被同一次長按的去重擋掉')
  const bare = rowPressBind(createRowPress({ ...clk, onLong: id => hits.push([id]) }), 'B/y')
  bare.onContextmenu({ clientX: 10, clientY: 10, preventDefault: () => {} })
  let bareStopped = false
  bare.onClickCapture({ stopImmediatePropagation: () => { bareStopped = true }, preventDefault: () => {} })
  assert.equal(bareStopped, false, '只有 contextmenu、沒有按下放開時，緊接著的點列也不被吞')
})

test('#3184 長按放開那一下 click 吞掉，放開後系統補送的 contextmenu 不重複開', () => {
  const clk = fakeTimers()
  const hits = []
  const p = createRowPress({ ...clk, onLong: id => hits.push(id) })
  const bind = rowPressBind(p, 'A/x')
  bind.onPointerdown({ pointerType: 'touch', clientX: 30, clientY: 40 })
  clk.advance(500)
  assert.deepEqual(hits, ['A/x'])
  bind.onPointerup()
  let stopped = false
  bind.onClickCapture({ stopImmediatePropagation: () => { stopped = true }, preventDefault: () => {} })
  assert.equal(stopped, true, '放開手指那一下不點進對話')
  bind.onContextmenu({ clientX: 30, clientY: 40, preventDefault: () => {} })
  assert.deepEqual(hits, ['A/x'], '同一次長按只開一次')
  clk.advance(1000)
  assert.equal(p.swallowClick(), false, '守門過了恢復正常點擊')
})

test('#3184 清單頁名單列與對話列都接長按，右鍵與長按開同一份選單', () => {
  const html = read('ui/pages/list/list.html')
  const menu = read('ui/pages/list/buddy-menu.mjs')
  const list = read('ui/pages/list/list.js')
  assert.ok(html.includes(`v-bind="listRowPressOf(c.roomRow ? { room: c.roomRow } : { friend: c })"`), '夥伴列接長按')
  assert.ok(html.includes(`v-bind="listRowPressOf(x.kind === 'friend' ? { friend: x.friend } : { room: x.room })"`), '對話列接長按')
  assert.ok(menu.includes('createRowPress'), '長按走既有的 row-press，不另寫一份')
  assert.ok(menu.includes('openRoomMenu(t.room, at)') && menu.includes('openBuddyMenu(t.friend, at)'), '長按開的就是右鍵那兩份選單')
  assert.ok(list.includes('listRowPressOf'), '清單頁有把長按綁定交給畫面')
})
