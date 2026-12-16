// 左右滑動切換大分頁的手勢（#3248；手機 pages/m 與電腦窄版共用同一份）：起手判斷、鎖定水平或垂直、跟手位移、放開吸附到哪一頁。
// 手勢的數字（邊緣 24px 留給系統返回、水平要明顯大於垂直 2 倍、拖過寬度 22% 或夠快就換頁、到頭有橡皮筋）全在這裡，兩邊不各抄一份。
// 不認識任何一頁的畫面：目前第幾頁、一共幾頁、換到哪一頁由呼叫端給（index／count／commit），LINE 外觀的分頁順序與手機不同也各用各的。
// 狀態（state）由呼叫端給一個物件（手機用 Vue 的 reactive）：{ mode, locked, x0, y0, t0, dx, shift, width, dragging }，控制器只改它、畫面自己讀。
// 事件只用到 touches[0].clientX／clientY、target、cancelable、preventDefault，長得像觸控事件的都能接（電腦窄版用觸控與手寫筆）。
// 頁數（count）一律由呼叫端給，這裡不預設：手機是四個大分頁、電腦窄版是它自己的分頁清單。
export const EDGE_PX = 24, LOCK_PX = 14, SWIPE_RATIO = 2, COMMIT_FRAC = 0.22, COMMIT_VELOCITY = 0.5, EDGE_RESIST = 0.3

// 只有離螢幕左右邊緣一段距離才接手（邊緣留給安卓系統的返回手勢）
export const swipeStartOk = (x, width, edge = EDGE_PX) => x >= edge && x <= width - edge

// 這次手指動作算水平滑動（h）、垂直捲動（v），還是還看不出來（null）。水平位移要明顯大於垂直位移（SWIPE_RATIO 倍）才算 h；斜的算 v（文字選取、上下捲動不會被誤判）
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
