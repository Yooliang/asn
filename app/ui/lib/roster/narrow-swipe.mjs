import { createSwipePager, SWIPE_BLOCK_BASE } from '../core/swipe-pager.mjs'
import { perf } from '../perf/perf-trace.mjs'

export const NARROW_SWIPE_BLOCK = `${SWIPE_BLOCK_BASE}, .tabbar, [role="menu"], [role="dialog"], .m-ops`

export const narrowSwipeState = () => ({ mode: '', locked: '', x0: 0, y0: 0, t0: 0, dx: 0, base: 0, shift: 0, width: 0, dragging: false, moving: false, loop: null, back: null, snap: false })

export const narrowSwipeShift = state => (state.dragging ? Math.round(state.shift) : 0)

export const narrowPagerIndex = (order, current) => Math.max(0, order.indexOf(current))

export function narrowNeighborKey(state, order, current) {
  if (!state.dragging || !state.shift) return ''
  const i = narrowPagerIndex(order, current) + (state.shift < 0 ? 1 : -1)
  return order[(i + order.length) % order.length] ?? ''
}

const loopOf = (state, order, current) => {
  const n = order.length
  return state.loop != null && order[(state.loop + n) % n] === current ? state.loop : null
}

export const narrowTrackIndex = (state, order, current) => loopOf(state, order, current) ?? narrowPagerIndex(order, current)

export function narrowPageOffset(state, order, current, key) {
  const n = order.length, at = narrowPagerIndex(order, current), page = order.indexOf(key), loop = loopOf(state, order, current)
  const back = loop == null ? state.back : null
  const before = loop === -1 || (back === -1 && at === 0) || (state.dragging && at === 0 && state.shift > 0)
  const after = loop === n || (back === n && at === n - 1) || (state.dragging && at === n - 1 && state.shift < 0)
  if (before && page === n - 1) return -n
  if (after && page === 0) return n
  return 0
}

export function narrowSettleLoop(state, defer = f => setTimeout(f, 32)) {
  state.back = null
  if (state.loop == null) return
  state.snap = true
  state.loop = null
  defer(() => { state.snap = false })
}

function wrapSide(state, at, n) {
  if (!state.dragging || !state.shift) return null
  if (at === 0 && state.shift > 0) return -1
  return at === n - 1 && state.shift < 0 ? n : null
}

export const narrowPagerTransform = (index, shift, count) => `translate3d(calc(${-index * 100 / count}% + ${Math.round(shift)}px), 0, 0)`

export const narrowChatTransform = (index, shift, chatIndex = 1) => `translate3d(calc(${(chatIndex - index) * 100}% + ${Math.round(shift)}px), 0, 0)`

/**
 * 電腦窄版左右滑切換大分頁的手勢處理（start／move／end 接觸控事件）：順序、目前第幾個、換頁走哪裡由呼叫端給，手勢是 swipe-pager 同一份
 * @param {object} o
 * @param {object} o.state narrowSwipeState() 的響應式物件，手勢控制器直接改它、畫面自己讀
 * @param {() => string[]} o.order 大分頁的順序（鍵），一共幾個、哪一個在第幾格都從這裡來
 * @param {() => string} o.current 目前的大分頁（鍵）
 * @param {(key: string) => void} o.pick 放開換到哪一個大分頁（名單頁的 pickTop）
 * @param {() => boolean} o.narrow 現在是不是窄版（只有窄版才接手）
 */
export function createNarrowSwipe({ state, order, current, pick, narrow, now, env }) {
  const index = () => Math.max(0, order().indexOf(current()))
  const pager = createSwipePager({
    state, index, count: () => order().length, loop: true,
    commit: to => {
      const n = order().length
      state.loop = to < 0 || to >= n ? to : null
      pick(order()[(to + n) % n])
    },
    blocked: () => !narrow(), blockSelector: NARROW_SWIPE_BLOCK, now, env,
  })
  const start = e => { if (narrow()) narrowSettleLoop(state); pager.start(e, 'narrow') }
  const end = () => {
    const side = wrapSide(state, index(), order().length)
    pager.end()
    state.back = state.loop == null ? side : null
  }
  return { start, move: pager.move, end: () => perf.switchSpan('滑動換頁', end, current) }
}
