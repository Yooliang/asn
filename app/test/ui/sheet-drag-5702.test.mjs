import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOSE_FRAC, FLICK_MIN_PX, FLICK_WINDOW_MS, createSheetDrag, dragShift, releaseSpeed, sheetVerdict } from '../../ui/lib/core/sheet-drag.mjs'
import { COMMIT_VELOCITY, EDGE_RESIST } from '../../ui/lib/core/swipe-pager.mjs'

const HEIGHT = 300

function rig({ busy = false, reduced = false, height = HEIGHT } = {}) {
  const clock = { t: 0 }
  const shifts = [], settles = []
  const state = { busy }
  const ctl = createSheetDrag({
    height: () => height,
    busy: () => state.busy,
    onShift: (dy, dragging) => shifts.push([dy, dragging]),
    onSettle: (verdict, info) => settles.push([verdict, info.reduced]),
    env: { now: () => clock.t, reduced: () => reduced },
  })
  const calls = []
  const ev = (y, extra = {}) => ({ pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, clientY: y, stopPropagation: () => calls.push('stop'), currentTarget: { setPointerCapture: id => calls.push(`capture${id}`), releasePointerCapture: id => calls.push(`release${id}`) }, ...extra })
  const at = (t, fn) => { clock.t = t; return fn() }
  return { ctl, shifts, settles, state, calls, ev, at }
}

const drag = (r, path) => {
  r.at(0, () => r.ctl.down(r.ev(100)))
  for (const [t, y] of path.slice(0, -1)) r.at(t, () => r.ctl.move(r.ev(y)))
  const [t, y] = path.at(-1)
  r.at(t, () => r.ctl.up(r.ev(y)))
}

test('#5702 常數沿用翻頁手勢的速度門檻與橡皮筋，另加三分之一高度與 100 毫秒視窗', () => {
  assert.equal(COMMIT_VELOCITY, 0.5)
  assert.equal(EDGE_RESIST, 0.3)
  assert.equal(CLOSE_FRAC, 1 / 3)
  assert.equal(FLICK_WINDOW_MS, 100)
  assert.equal(FLICK_MIN_PX, 30)
})

test('#5702 位移門檻：剛好三分之一關閉、差一點彈回（慢慢拖，速度不算）', () => {
  const edge = HEIGHT * CLOSE_FRAC
  const over = rig()
  drag(over, [[300, 100 + edge - 20], [600, 100 + edge]])
  assert.deepEqual(over.settles, [['close', false]])
  const under = rig()
  drag(under, [[300, 100 + edge - 20], [600, 100 + edge - 1]])
  assert.deepEqual(under.settles, [['back', false]])
})

test('#5702 速度門檻：最後 100 毫秒夠快且位移至少 30 像素就關閉，太慢或位移不夠都彈回', () => {
  const fast = rig()
  drag(fast, [[400, 110], [450, 120], [500, 170]])
  assert.ok(releaseSpeed([{ t: 400, y: 110 }, { t: 450, y: 120 }, { t: 500, y: 170 }], 500) >= COMMIT_VELOCITY)
  assert.deepEqual(fast.settles, [['close', false]], '位移 70、最後 100 毫秒速度 0.6 像素每毫秒')
  const slow = rig()
  drag(slow, [[300, 120], [600, 135], [900, 150]])
  assert.deepEqual(slow.settles, [['back', false]], '位移 50 但很慢')
  const short = rig()
  drag(short, [[480, 108], [500, 120]])
  assert.deepEqual(short.settles, [['back', false]], '速度夠但位移只有 20，不到 30')
  const stale = rig()
  drag(stale, [[100, 160], [600, 161], [700, 162]])
  assert.deepEqual(stale.settles, [['back', false]], '前面快、最後停住：只看最後 100 毫秒')
})

test('#5702 向上拖是橡皮筋（打折到 0.3 倍）、放開彈回；向下照原值跟手', () => {
  assert.equal(dragShift(-100), -100 * EDGE_RESIST)
  assert.equal(dragShift(80), 80)
  const r = rig()
  r.at(0, () => r.ctl.down(r.ev(200)))
  r.at(50, () => r.ctl.move(r.ev(100)))
  r.at(100, () => r.ctl.move(r.ev(160)))
  assert.deepEqual(r.shifts.map(s => s[0]), [0, -100 * EDGE_RESIST, -40 * EDGE_RESIST])
  r.at(150, () => r.ctl.up(r.ev(100)))
  assert.deepEqual(r.settles, [['back', false]])
})

test('#5702 忙碌時拖得再遠也不關，放開彈回', () => {
  const r = rig({ busy: true })
  drag(r, [[100, 300], [200, 400]])
  assert.ok(r.shifts.some(s => s[0] > HEIGHT * CLOSE_FRAC), '前提：位移已經過了門檻')
  assert.deepEqual(r.settles, [['back', false]])
})

test('#5702 pointercancel 一律彈回，不關、也不留下拖曳中的狀態', () => {
  const r = rig()
  r.at(0, () => r.ctl.down(r.ev(100)))
  r.at(20, () => r.ctl.move(r.ev(350)))
  assert.ok(r.ctl.active())
  r.at(40, () => r.ctl.cancel(r.ev(350)))
  assert.deepEqual(r.settles, [['back', false]])
  assert.ok(!r.ctl.active())
  r.at(60, () => r.ctl.up(r.ev(350)))
  assert.equal(r.settles.length, 1, '取消之後的放開不再處理')
})

test('#5702 起點只在手把：沒有按下就送來的移動與放開都不處理；第二根手指與右鍵不起手', () => {
  const r = rig()
  r.at(0, () => r.ctl.move(r.ev(300)))
  r.at(10, () => r.ctl.up(r.ev(300)))
  assert.deepEqual([r.shifts, r.settles], [[], []])
  assert.equal(r.ctl.down(r.ev(100, { pointerType: 'mouse', button: 2 })), false)
  assert.equal(r.ctl.down(r.ev(100, { isPrimary: false })), false)
  assert.ok(r.ctl.down(r.ev(100)))
  assert.equal(r.ctl.down(r.ev(100, { pointerId: 2 })), false, '拖曳中不接第二個指標')
  r.at(20, () => r.ctl.move(r.ev(200, { pointerId: 2 })))
  assert.deepEqual(r.shifts.map(s => s[0]), [0], '別的指標的移動不跟')
})

test('#5702 滑鼠也能拖（電腦窄版視窗）；手把自己收下事件、不往上傳，並抓住指標', () => {
  const r = rig()
  const mouse = (y, x = {}) => r.ev(y, { pointerType: 'mouse', ...x })
  r.at(0, () => r.ctl.down(mouse(100)))
  r.at(30, () => r.ctl.move(mouse(250)))
  r.at(60, () => r.ctl.up(mouse(250)))
  assert.deepEqual(r.settles, [['close', false]])
  assert.ok(r.calls.includes('capture1') && r.calls.includes('release1'))
  assert.ok(r.calls.filter(c => c === 'stop').length >= 3, '按下、移動、放開都停止往上傳')
})

test('#5702 減少動態效果：手勢照樣能拖、能關，只是結果帶上 reduced 讓外殼跳過動畫', () => {
  const r = rig({ reduced: true })
  drag(r, [[100, 400]])
  assert.deepEqual(r.settles, [['close', true]])
  assert.ok(r.shifts.length >= 1, '前提：拖曳有回報位移')
})

test('#5702 判斷函式自己的邊界：高度為 0 一律彈回；速度與位移分別達標才關', () => {
  assert.equal(sheetVerdict({ dy: 500, height: 0, speed: 9 }), 'back')
  assert.equal(sheetVerdict({ dy: 29, height: 900, speed: 2 }), 'back')
  assert.equal(sheetVerdict({ dy: 30, height: 900, speed: 0.5 }), 'close')
  assert.equal(sheetVerdict({ dy: 30, height: 900, speed: 0.49 }), 'back')
})
