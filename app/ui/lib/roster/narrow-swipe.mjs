import { createSwipePager, SWIPE_BLOCK_BASE } from '../core/swipe-pager.mjs'
import { perf } from '../perf/perf-trace.mjs'

export const NARROW_SWIPE_BLOCK = `${SWIPE_BLOCK_BASE}, .tabbar, [role="menu"], [role="dialog"], .m-ops`

export const narrowSwipeState = () => ({ mode: '', locked: '', x0: 0, y0: 0, t0: 0, dx: 0, base: 0, shift: 0, width: 0, dragging: false, moving: false, loopIndex: null, back: null, snap: false, targetIndex: null, from: '' })

export const narrowSwipeShift = state => (state.dragging ? Math.round(state.shift) : 0)

export const narrowPagerIndex = (order, current) => Math.max(0, order.indexOf(current))

export function narrowNeighborKey(state, order, current) {
  if (!state.dragging || !state.shift) return ''
  const i = narrowPagerIndex(order, current) + (state.shift < 0 ? 1 : -1)
  return order[(i + order.length) % order.length] ?? ''
}

const loopOf = (state, order, current) => {
  const n = order.length
  return state.loopIndex != null && (state.targetIndex === state.loopIndex || order[((state.loopIndex % n) + n) % n] === current) ? state.loopIndex : null
}

export const narrowTrackIndex = (state, order, current) => state.targetIndex ?? loopOf(state, order, current) ?? narrowPagerIndex(order, current)

export const narrowSwipeTargetKey = (state, order) => (state.targetIndex == null || !order.length ? '' : order[((state.targetIndex % order.length) + order.length) % order.length])

export function narrowSwipeLanded(state, order, current) {
  if (state.targetIndex == null) return false
  if (current !== narrowSwipeTargetKey(state, order) && current === state.from) return false
  state.targetIndex = null
  state.from = ''
  return true
}

export function narrowPageOffset(state, order, current, key) {
  const n = order.length, page = order.indexOf(key)
  if (!n || page < 0 || (!state.dragging && state.targetIndex == null && state.loopIndex == null && state.back == null)) return 0
  const at = narrowPagerIndex(order, current)
  const back = (state.back === -1 && at === 0) || (state.back === n && at === n - 1) ? state.back : null
  const base = state.targetIndex ?? loopOf(state, order, current) ?? back ?? at
  const pos = base - (state.dragging && state.width > 0 ? state.shift / state.width : 0)
  const off = Math.round((pos - page) / n) * n
  return Math.abs(page + off - pos) < 1 ? off + 0 : 0
}

export function narrowClearSwipeTarget(state, defer = f => setTimeout(f, 32)) {
  state.targetIndex = null
  state.from = ''
  state.back = null
  if (state.loopIndex == null) return
  state.snap = true
  state.loopIndex = null
  defer(() => { state.snap = false })
}

export function narrowSettleLoop(state, defer = f => setTimeout(f, 32)) {
  if (state.targetIndex != null && state.loopIndex === state.targetIndex) return
  state.back = null
  if (state.loopIndex == null) return
  state.snap = true
  state.loopIndex = null
  defer(() => { state.snap = false })
}

function wrapSide(state, at, n) {
  if (!state.dragging || !state.shift) return null
  if (at === 0 && state.shift > 0) return -1
  return at === n - 1 && state.shift < 0 ? n : null
}

export const narrowPagerTransform = (index, shift, count) => `translate3d(calc(${-index * 100 / count}% + ${Math.round(shift)}px), 0, 0)`

export const narrowChatTransform = (index, shift, chatIndex = 1, count = 0) => `translate3d(calc(${(chatIndex + (count ? Math.round((index - chatIndex) / count) * count : 0) - index) * 100}% + ${Math.round(shift)}px), 0, 0)`

export function createNarrowSwipe({ state, order, current, pick, narrow, now, env }) {
  const index = () => state.targetIndex ?? Math.max(0, order().indexOf(current()))
  const pager = createSwipePager({
    state, index, count: () => order().length, loop: true,
    commit: to => {
      const n = order().length
      state.from = narrowSwipeTargetKey(state, order()) || current()
      state.targetIndex = to
      state.loopIndex = to < 0 || to >= n ? to : null
      pick(order()[((to % n) + n) % n])
    },
    blocked: () => !narrow(), blockSelector: NARROW_SWIPE_BLOCK, now, env,
  })
  const start = e => { if (narrow()) narrowSettleLoop(state); pager.start(e, 'narrow') }
  const end = () => {
    const side = wrapSide(state, index(), order().length)
    pager.end()
    state.back = state.loopIndex == null ? side : null
  }
  return { start, move: pager.move, end: () => perf.switchSpan('滑動換頁', end, current) }
}
