// 左右滑手勢的共用控制器（#3248，lib/core/swipe-pager.mjs）：手機換大分頁用它，電腦窄版之後也用它。
// 這裡用「長得像觸控事件」的假事件直接餵控制器，驗：起手要避開哪些地方、什麼時候算水平或垂直、跟手位移與橡皮筋、放開換不換頁、狀態收乾淨。
// 手機端的接線（blocked／blockSelector／commit）由 android.test.mjs 與 mobile-fourth.test.mjs 守；純函式的數字由 mobile.test.mjs 守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMMIT_FRAC, COMMIT_VELOCITY, EDGE_PX, EDGE_RESIST, LOCK_PX, SCROLLX_SELECTOR, SCROLL_TERM_SELECTOR, SWIPE_BLOCK_BASE, SWIPE_RATIO,
  createSwipePager, pagerShift, swipeLock, swipeStartOk, swipeTarget
} from '../../ui/lib/core/swipe-pager.mjs'
import * as mobile from '../../ui/lib/mobile/mobile.mjs'

const WIDTH = 400
const fresh = () => ({ mode: '', locked: '', x0: 0, y0: 0, t0: 0, dx: 0, shift: 0, width: 0, dragging: false })
const touch = (x, y = 300, extra = {}) => ({ touches: [{ clientX: x, clientY: y }], target: null, cancelable: true, preventDefault() { this.prevented = true }, ...extra })
/** 假的按下位置：closest 只認指定的選擇器，其餘回 null */
const targetAt = hits => ({ closest: sel => (sel in hits ? hits[sel] : null) })

function build({ index = 1, count = 4, blocked = () => false, selection = '', blockSelector, clock = { t: 1000 } } = {}) {
  const calls = { lock: 0, commit: [] }
  const state = fresh()
  const pager = createSwipePager({
    state,
    index: () => index,
    count: () => count,
    blocked,
    ...(blockSelector ? { blockSelector } : {}),
    onLock: () => { calls.lock++ },
    commit: t => { calls.commit.push(t) },
    now: () => clock.t,
    env: { width: () => WIDTH, selection: () => selection },
  })
  return { pager, state, calls, clock }
}

// ---------- 起手：哪些地方不接手 ----------
test('起手：離邊緣夠遠、單指、沒被擋，就記下起點與螢幕寬度', () => {
  const { pager, state } = build()
  pager.start(touch(200, 310), 'pager')
  assert.equal(state.mode, 'pager')
  assert.deepEqual([state.x0, state.y0, state.dx, state.shift, state.width, state.t0], [200, 310, 0, 0, WIDTH, 1000])
})

test('起手：邊緣 24px 留給系統返回手勢（左右兩邊都是），剛好在線上算接手', () => {
  for (const x of [0, EDGE_PX - 1, WIDTH - EDGE_PX + 1, WIDTH]) {
    const { pager, state } = build()
    pager.start(touch(x), 'pager')
    assert.equal(state.mode, '', `x=${x} 不該接手`)
  }
  for (const x of [EDGE_PX, WIDTH - EDGE_PX]) {
    const { pager, state } = build()
    pager.start(touch(x), 'pager')
    assert.equal(state.mode, 'pager', `x=${x} 剛好在線上要接手`)
  }
  assert.equal(swipeStartOk(EDGE_PX, WIDTH), true)
  assert.equal(swipeStartOk(EDGE_PX - 1, WIDTH), false)
})

test('起手：多指、呼叫端說現在不接手（浮層開著）、正在選文字，都不接手', () => {
  const two = { ...touch(200), touches: [{ clientX: 200, clientY: 300 }, { clientX: 220, clientY: 300 }] }
  const a = build(); a.pager.start(two, 'pager'); assert.equal(a.state.mode, '')
  const b = build({ blocked: () => true }); b.pager.start(touch(200), 'pager'); assert.equal(b.state.mode, '')
  const c = build({ selection: '一段被選起來的字' }); c.pager.start(touch(200), 'pager'); assert.equal(c.state.mode, '')
})

test('起手：按在輸入框、工具列、放大看照片的畫面等地方不接手；預設用兩邊共同的清單，呼叫端可以多擋', () => {
  const base = SWIPE_BLOCK_BASE
  const a = build()
  a.pager.start(touch(200, 300, { target: targetAt({ [base]: {} }) }), 'pager')
  assert.equal(a.state.mode, '', '共同清單裡的元素擋下來')
  // 手機多擋拖排序把手：換成自己的清單後，共同清單的元素照擋、多出來的也擋
  const own = `${base}, .m-dv-grip`
  const b = build({ blockSelector: own })
  b.pager.start(touch(200, 300, { target: targetAt({ [own]: {} }) }), 'pager')
  assert.equal(b.state.mode, '')
  // 沒命中任何一個選擇器就接手
  const c = build({ blockSelector: own })
  c.pager.start(touch(200, 300, { target: targetAt({}) }), 'pager')
  assert.equal(c.state.mode, 'pager')
  for (const word of ['input', 'textarea', 'select', 'contenteditable', '.toolbar', '.photo-viewer', '.picker']) assert.ok(base.includes(word), `共同清單要有 ${word}`)
})

test('起手：終端畫面整塊不接手；訊息裡真的寬到要橫向捲的表格／程式碼不接手，沒溢出的照常接手', () => {
  const term = build()
  term.pager.start(touch(200, 300, { target: targetAt({ [SCROLL_TERM_SELECTOR]: {} }) }), 'pager')
  assert.equal(term.state.mode, '')
  const wide = build()
  wide.pager.start(touch(200, 300, { target: targetAt({ [SCROLLX_SELECTOR]: { scrollWidth: 900, clientWidth: 300 } }) }), 'pager')
  assert.equal(wide.state.mode, '')
  const narrow = build()
  narrow.pager.start(touch(200, 300, { target: targetAt({ [SCROLLX_SELECTOR]: { scrollWidth: 300, clientWidth: 300 } }) }), 'pager')
  assert.equal(narrow.state.mode, 'pager')
})

test('起手：上一次沒收乾淨的狀態會先清掉，被擋時也清（不會帶著舊的鎖定進下一次）', () => {
  const { pager, state } = build({ blocked: () => true })
  Object.assign(state, { mode: 'pager', locked: 'h' })
  pager.start(touch(200), 'pager')
  assert.equal(state.mode, '')
  assert.equal(state.locked, '')
})

// ---------- 移動：水平還是垂直 ----------
test('移動：還沒到鎖定門檻時什麼都不做；垂直先到就放手給系統捲動，不再接手這一次', () => {
  const { pager, state, calls } = build()
  pager.start(touch(200, 300), 'pager')
  const small = touch(200 + LOCK_PX - 1, 300 + 2)
  pager.move(small)
  assert.equal(state.locked, '')
  assert.equal(state.mode, 'pager', '還看不出來，繼續等')
  assert.equal(small.prevented, undefined)
  pager.move(touch(205, 300 + LOCK_PX + 6))
  assert.equal(state.mode, '', '垂直：放手')
  assert.equal(calls.lock, 0)
  pager.move(touch(300, 300))   // 放手後再怎麼動都不接手
  assert.equal(state.locked, '')
})

test('移動：水平位移明顯大於垂直（2 倍）才鎖定；斜的算垂直；鎖定那一下叫 onLock 一次、之後擋掉瀏覽器預設的捲動', () => {
  assert.equal(swipeLock(30, 10), 'h')
  assert.equal(swipeLock(30, 20), 'v', '斜的（30 對 20 不到 2 倍）算垂直，文字選取與上下捲動不會被誤判成換頁')
  assert.equal(swipeLock(20, 30), 'v')
  assert.equal(swipeLock(20, 12), null, '水平過了門檻但還沒到 2 倍、垂直也沒過門檻：繼續等')
  assert.equal(swipeLock(10, 5), null)
  const { pager, state, calls } = build()
  pager.start(touch(200, 300), 'pager')
  const first = touch(200 + LOCK_PX + 6, 302)
  pager.move(first)
  assert.equal(state.locked, 'h')
  assert.equal(state.dragging, true)
  assert.equal(calls.lock, 1)
  assert.equal(first.prevented, true, '水平拖動時要擋掉頁面的捲動')
  assert.equal(state.shift, 0, '鎖定那一格不跳：位移從 0 開始，不是一口氣跳過死區那 20 像素')
  const next = touch(260, 303)
  pager.move(next)
  assert.equal(calls.lock, 1, '只在剛鎖定那一下叫')
  assert.equal(state.dx, 60, 'dx 仍是從按下去起算的全量，換不換頁看它')
  assert.equal(state.shift, 40, '中間那幾頁跟手一比一，位移從鎖定點（20）起算')
})

test('移動：事件不能取消（cancelable 為假）就不叫 preventDefault', () => {
  const { pager } = build()
  pager.start(touch(200, 300), 'pager')
  const e = touch(260, 300, { cancelable: false })
  pager.move(e)
  assert.equal(e.prevented, undefined)
})

test('移動：沒有起手（被擋或已放手）時直接忽略，不會算位移也不叫 onLock', () => {
  const { pager, state, calls } = build()
  pager.move(touch(300, 300))
  assert.deepEqual([state.mode, state.locked, state.dragging, state.shift], ['', '', false, 0])
  assert.equal(calls.lock, 0)
})

test('移動：第一頁往右拉、最後一頁往左拉有橡皮筋（打折）；中間頁一比一', () => {
  const first = build({ index: 0 })
  first.pager.start(touch(200), 'pager'); first.pager.move(touch(220)); first.pager.move(touch(260))
  assert.equal(first.state.shift, 40 * 0.3)
  const last = build({ index: 3 })
  last.pager.start(touch(200), 'pager'); last.pager.move(touch(180)); last.pager.move(touch(140))
  assert.equal(last.state.shift, -40 * 0.3)
  const inward = build({ index: 0 })
  inward.pager.start(touch(200), 'pager'); inward.pager.move(touch(180)); inward.pager.move(touch(140))
  assert.equal(inward.state.shift, -40, '往有頁的那邊拉不打折')
  assert.equal(pagerShift(0, 100, 4), 30)
  assert.equal(pagerShift(3, -100, 4), -30)
  assert.equal(pagerShift(2, -100, 4), -100)
})

test('頁數由呼叫端給：只有兩頁時第二頁就是最後一頁（橡皮筋跟著頁數走，不是寫死四頁）', () => {
  const { pager, state } = build({ index: 1, count: 2 })
  pager.start(touch(200), 'pager'); pager.move(touch(180)); pager.move(touch(140))
  assert.equal(state.shift, -40 * 0.3)
})

function drag(b, from, to, ms = 600) {
  b.pager.start(touch(from), 'pager')
  b.pager.move(touch(to))
  b.clock.t += ms
  b.pager.end()
}

test('放開：拖過寬度 22% 就換到隔壁頁（往左拉＝下一頁、往右拉＝上一頁）', () => {
  const far = Math.ceil(WIDTH * COMMIT_FRAC) + 2
  const next = build({ index: 1 }); drag(next, 300, 300 - far)
  assert.deepEqual(next.calls.commit, [2])
  const prev = build({ index: 1 }); drag(prev, 100, 100 + far)
  assert.deepEqual(prev.calls.commit, [0])
})

test('放開：沒拖夠又不夠快就留在原頁；很快但至少 30px 的一撥也換頁；很快但不到 30px 不算', () => {
  const stay = build({ index: 1 }); drag(stay, 300, 300 - 60, 600)
  assert.deepEqual(stay.calls.commit, [])
  const fling = build({ index: 1 }); drag(fling, 300, 300 - 40, 40)
  assert.deepEqual(fling.calls.commit, [2], '40px 在 40 毫秒內＝每毫秒 1px，夠快')
  const tiny = build({ index: 1 }); drag(tiny, 300, 300 - 20, 10)
  assert.deepEqual(tiny.calls.commit, [], '不到 30px 再快也不換')
  assert.equal(swipeTarget({ index: 1, dx: -40, dt: 40, width: WIDTH, count: 4 }), 2)
  assert.equal(swipeTarget({ index: 1, dx: -20, dt: 10, width: WIDTH, count: 4 }), 1)
})

test('放開：已經在頭或尾還往外拉，就算拖過頭也不換頁、不叫 commit', () => {
  const head = build({ index: 0 }); drag(head, 100, 380)
  assert.deepEqual(head.calls.commit, [])
  const tail = build({ index: 3 }); drag(tail, 370, 20)
  assert.deepEqual(tail.calls.commit, [])
  assert.equal(swipeTarget({ index: 0, dx: 300, dt: 600, width: WIDTH, count: 4 }), 0)
  assert.equal(swipeTarget({ index: 3, dx: -300, dt: 600, width: WIDTH, count: 4 }), 3)
})

test('放開：用起手時記下的寬度算比例（中途視窗寬度變了也不影響這一次）', () => {
  let width = WIDTH
  const state = fresh(), commits = []
  const pager = createSwipePager({ state, index: () => 1, count: () => 4, commit: t => commits.push(t), now: () => 0, env: { width: () => width, selection: () => '' } })
  pager.start(touch(300), 'pager'); pager.move(touch(300 - 60))
  width = 100   // 之後視窗變窄：照現在的寬度 60px 就超過 22%，但這一次要照起手時的 400 算（88px 才算）
  pager.end()
  assert.deepEqual(commits, [])
})

test('放開後狀態收乾淨：位移歸零、不再是拖動中、不再鎖定', () => {
  const b = build({ index: 1 }); drag(b, 300, 100)
  assert.deepEqual([b.state.mode, b.state.locked, b.state.dragging, b.state.shift], ['', '', false, 0])
})

test('放開：只有碰一下、或垂直捲動後收手（沒鎖水平），不換頁也把狀態收乾淨', () => {
  const tap = build({ index: 1 })
  tap.pager.start(touch(200), 'pager'); tap.pager.end()
  assert.deepEqual(tap.calls.commit, [])
  assert.deepEqual([tap.state.mode, tap.state.locked, tap.state.dragging], ['', '', false])
  const scroll = build({ index: 1 })
  scroll.pager.start(touch(200), 'pager'); scroll.pager.move(touch(205, 400)); scroll.pager.end()
  assert.deepEqual(scroll.calls.commit, [])
  assert.equal(scroll.state.dragging, false)
})

test('沒起手就收手（touchcancel 接在 end 上）也安全，什麼都不會發生', () => {
  const b = build()
  assert.doesNotThrow(() => b.pager.end())
  assert.deepEqual(b.calls.commit, [])
})

// ---------- 手機這邊的出口 ----------
test('手機不擋的、多擋的：手機的清單＝兩邊共同的清單＋設備頁拖排序的把手；手機的頁數是四個大分頁', () => {
  assert.equal(mobile.SWIPE_BLOCK_SELECTOR, `${SWIPE_BLOCK_BASE}, .m-dv-grip`)
  assert.equal(mobile.TABS.length, 4)
  // 手機沒有另抄一份手勢的數字或函式：mobile.mjs 不再 export 這些名字（有就是又抄了一份）
  for (const k of ['EDGE_PX', 'LOCK_PX', 'SWIPE_RATIO', 'COMMIT_FRAC', 'COMMIT_VELOCITY', 'EDGE_RESIST', 'swipeStartOk', 'swipeLock', 'pagerShift', 'swipeTarget', 'inScrollableX', 'SCROLLX_SELECTOR', 'SCROLL_TERM_SELECTOR']) {
    assert.equal(k in mobile, false, `${k} 要從共用的 lib/core/swipe-pager.mjs 拿，mobile.mjs 不另放一份`)
  }
})

// 門檻釘成字面值（雯在 #3253 的觀察）：手機與電腦窄版共用這一份，改任何一個數字都要在這裡一起改、PR 說明講明兩邊的手感都會變。
// 不用常數對常數比（改常數時測試跟著動，等於沒釘）：每一個數字各用一個行為在邊界上驗。
test('門檻釘成字面值：邊緣 24px、鎖定 14px、水平要垂直的 2 倍、拖過寬度 22%、速度 0.5 px/ms 且至少 30px、橡皮筋 0.3', () => {
  assert.deepEqual(
    { EDGE_PX, LOCK_PX, SWIPE_RATIO, COMMIT_FRAC, COMMIT_VELOCITY, EDGE_RESIST },
    { EDGE_PX: 24, LOCK_PX: 14, SWIPE_RATIO: 2, COMMIT_FRAC: 0.22, COMMIT_VELOCITY: 0.5, EDGE_RESIST: 0.3 })
  // 邊緣 24px：寬 400，24 與 376 接手、23 與 377 不接手
  assert.deepEqual([23, 24, 376, 377].map(x => swipeStartOk(x, 400)), [false, true, true, false])
  // 鎖定 14px、水平要垂直的 2 倍：13 還看不出來、14 算水平；水平 28／垂直 14 剛好算水平、27／14 算垂直
  assert.deepEqual([swipeLock(13, 0), swipeLock(14, 0), swipeLock(28, 14), swipeLock(27, 14), swipeLock(0, 14)], [null, 'h', 'h', 'v', 'v'])
  // 拖過寬度 22%：寬 400 → 88px 換頁、87px 不換（慢慢拖，不靠速度）
  assert.equal(swipeTarget({ index: 1, dx: -88, dt: 5000, width: 400, count: 4 }), 2)
  assert.equal(swipeTarget({ index: 1, dx: -87, dt: 5000, width: 400, count: 4 }), 1)
  // 速度 0.5 px/ms 且至少 30px：30px 用 60ms 剛好 0.5 換頁、61ms 不換；快但只有 29px 不換
  assert.equal(swipeTarget({ index: 1, dx: -30, dt: 60, width: 400, count: 4 }), 2)
  assert.equal(swipeTarget({ index: 1, dx: -30, dt: 61, width: 400, count: 4 }), 1)
  assert.equal(swipeTarget({ index: 1, dx: -29, dt: 10, width: 400, count: 4 }), 1)
  // 橡皮筋 0.3：頭尾往外拉 100px 只走 30px；中間一比一
  assert.deepEqual([pagerShift(0, 100, 4), pagerShift(3, -100, 4), pagerShift(1, 100, 4)], [30, -30, 100])
})
