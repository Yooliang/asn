export const EDGE_PX = 24, LOCK_PX = 14, SWIPE_RATIO = 2, COMMIT_FRAC = 0.22, COMMIT_VELOCITY = 0.5, EDGE_RESIST = 0.3

export const swipeStartOk = (x, width, edge = EDGE_PX) => x >= edge && x <= width - edge

export function swipeLock(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy)
  if (ax < LOCK_PX && ay < LOCK_PX) return null
  if (ay >= LOCK_PX && ax < ay * SWIPE_RATIO) return 'v'
  if (ax >= LOCK_PX && ax >= ay * SWIPE_RATIO) return 'h'
  return null
}

// 跟手位移：到了最左或最右那一頁還往外拉，就打折（橡皮筋）
export function pagerShift(index, dx, count) {
  if ((index <= 0 && dx > 0) || (index >= count - 1 && dx < 0)) return dx * EDGE_RESIST
  return dx
}

export function swipeTarget({ index, dx, dt, width, count, loop = false }) {
  const v = dt > 0 ? Math.abs(dx) / dt : 0
  const far = Math.abs(dx) >= width * COMMIT_FRAC || (v >= COMMIT_VELOCITY && Math.abs(dx) >= 30)
  if (!far) return index
  const to = index + (dx < 0 ? 1 : -1)
  return loop ? to : Math.max(0, Math.min(count - 1, to))
}

export const SCROLLX_SELECTOR = '.md-tablewrap, .md-code, .wake-tags'
export const SCROLLX_ROW_SELECTOR = '.m-act'
export function inScrollableX(target) {
  const el = target?.closest?.(SCROLLX_SELECTOR) ?? target?.closest?.(SCROLLX_ROW_SELECTOR)?.querySelector?.(SCROLLX_SELECTOR)
  return !!el && Number(el.scrollWidth) > Number(el.clientWidth) + 1
}
export const SCROLL_TERM_SELECTOR = '.term-view-screen'
export const SWIPE_BLOCK_BASE = 'input, textarea, select, [contenteditable="true"], .toolbar, .photo-viewer, .picker'

const browserEnv = {
  width: () => window.innerWidth,
  selection: () => String(window.getSelection?.() ?? ''),
  at: (x, y, target) => (Number.isFinite(x) && Number.isFinite(y) ? target?.ownerDocument?.elementFromPoint?.(x, y) : null),
}

function elementAt(env, e, t) {
  try { return env.at?.(t.clientX, t.clientY, e.target) ?? null } catch (err) {
    console.warn('[ASN]', `滑頁起手查觸控落點失敗：${err?.message ?? err}`)
    return null
  }
}

export function createSwipePager({ state, index, count, commit, blocked = () => false, blockSelector = SWIPE_BLOCK_BASE, onLock = () => {}, now = () => Date.now(), env = browserEnv, loop = false }) {
  function start(e, mode) {
    state.mode = ''; state.locked = ''
    if (e.touches.length !== 1 || blocked()) return
    const t = e.touches[0]
    const width = env.width()
    if (!swipeStartOk(t.clientX, width)) return
    if (e.target?.closest?.(blockSelector)) return
    if (e.target?.closest?.(SCROLL_TERM_SELECTOR)) return
    if (inScrollableX(e.target) || inScrollableX(elementAt(env, e, t))) return
    if (env.selection().length > 0) return
    Object.assign(state, { mode, x0: t.clientX, y0: t.clientY, t0: now(), dx: 0, base: 0, shift: 0, width })
  }
  function move(e) {
    if (!state.mode) return
    const t = e.touches[0]
    const dx = t.clientX - state.x0, dy = t.clientY - state.y0
    if (!state.locked) {
      const l = swipeLock(dx, dy)
      if (l === 'v') { state.mode = ''; return }
      if (l !== 'h') return
      state.locked = 'h'; state.dragging = true; state.base = dx
      onLock()
    }
    if (e.cancelable) e.preventDefault()
    state.dx = dx
    state.shift = loop ? dx - state.base : pagerShift(index(), dx - state.base, count())
  }
  function end() {
    const { mode, locked, dx, t0, width } = state
    if (!mode || locked !== 'h') { state.mode = ''; state.locked = ''; state.dragging = false; return }
    state.dragging = false; state.locked = ''
    const to = swipeTarget({ index: index(), dx, dt: now() - t0, width, count: count(), loop })
    state.shift = 0; state.mode = ''
    if (to !== index()) commit(to)
  }
  return { start, move, end }
}
