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

// 放開時吸附到哪一頁：拖過寬度的一定比例，或夠快（px/ms）
export function swipeTarget({ index, dx, dt, width, count }) {
  const v = dt > 0 ? Math.abs(dx) / dt : 0
  const far = Math.abs(dx) >= width * COMMIT_FRAC || (v >= COMMIT_VELOCITY && Math.abs(dx) >= 30)
  if (!far) return index
  return Math.max(0, Math.min(count - 1, index + (dx < 0 ? 1 : -1)))
}

// 手指按下的地方能不能開始滑：輸入框、下拉選單、可橫向捲動的工具列、放大看照片的畫面都不接手
// 訊息裡橫向可捲動的區塊（寬表格、程式碼）：手指在上面橫向滑是要捲動它，不是換頁。只在「真的寬到需要捲」時才擋，沒溢出的表格照常可換頁
export const SCROLLX_SELECTOR = '.md-tablewrap, .md-code'
export function inScrollableX(target) {
  const el = target?.closest?.(SCROLLX_SELECTOR)
  return !!el && Number(el.scrollWidth) > Number(el.clientWidth) + 1
}
// 終端畫面（看別台電腦的終端）：手指在上面橫向滑是要讓終端自己捲，不換分頁；沒有可捲內容也不換（整個區域不接手）
export const SCROLL_TERM_SELECTOR = '.term-view-screen'
// 一律不接手的元素（兩邊共同的部分）；各端自己多擋的（例如手機的拖排序把手）接在後面
export const SWIPE_BLOCK_BASE = 'input, textarea, select, [contenteditable="true"], .toolbar, .photo-viewer, .picker'

const browserEnv = {
  width: () => window.innerWidth,
  selection: () => String(window.getSelection?.() ?? ''),
}

/**
 * 建一組手勢處理：start／move／end 分別接觸控的 touchstart、touchmove、touchend（touchcancel 也接 end）。
 * @param {object} o
 * @param {object} o.state 手勢狀態（reactive 物件），控制器直接改它
 * @param {() => number} o.index 目前在第幾頁
 * @param {() => number} o.count 一共幾頁
 * @param {(target: number) => void} o.commit 放開時決定換頁，傳目標頁的序號（沒換頁就不叫）
 * @param {() => boolean} [o.blocked] 現在不接手（例如浮層開著）
 * @param {string} [o.blockSelector] 按下的地方在這些元素裡就不接手
 * @param {() => void} [o.onLock] 剛判定是左右滑動的那一下（例如叫掉下拉重整）
 * @param {() => number} [o.now] 時鐘（毫秒），測試用
 * @param {{ width: () => number, selection: () => string }} [o.env] 螢幕寬度與目前選取的文字，測試用
 */
export function createSwipePager({ state, index, count, commit, blocked = () => false, blockSelector = SWIPE_BLOCK_BASE, onLock = () => {}, now = () => Date.now(), env = browserEnv }) {
  function start(e, mode) {
    state.mode = ''; state.locked = ''
    if (e.touches.length !== 1 || blocked()) return
    const t = e.touches[0]
    const width = env.width()
    if (!swipeStartOk(t.clientX, width)) return
    if (e.target?.closest?.(blockSelector)) return
    if (e.target?.closest?.(SCROLL_TERM_SELECTOR)) return   // 在終端畫面上滑：交給終端自己捲，不換頁
    if (inScrollableX(e.target)) return   // 在橫向可捲的表格／程式碼上滑：只捲它，不換頁
    if (env.selection().length > 0) return   // 正在選文字
    Object.assign(state, { mode, x0: t.clientX, y0: t.clientY, t0: now(), dx: 0, shift: 0, width })
  }
  function move(e) {
    if (!state.mode) return
    const t = e.touches[0]
    const dx = t.clientX - state.x0, dy = t.clientY - state.y0
    if (!state.locked) {
      const l = swipeLock(dx, dy)
      if (l === 'v') { state.mode = ''; return }   // 垂直就放手給系統捲動
      if (l !== 'h') return
      state.locked = 'h'; state.dragging = true
      onLock()
    }
    if (e.cancelable) e.preventDefault()
    state.dx = dx
    state.shift = pagerShift(index(), dx, count())
  }
  function end() {
    const { mode, locked, dx, t0, width } = state
    if (!mode || locked !== 'h') { state.mode = ''; state.locked = ''; state.dragging = false; return }
    state.dragging = false; state.locked = ''
    const to = swipeTarget({ index: index(), dx, dt: now() - t0, width, count: count() })
    state.shift = 0; state.mode = ''
    if (to !== index()) commit(to)
  }
  return { start, move, end }
}
