import { sinceMs } from '../core/paced-query.mjs'

/** 一次向後端要幾行歷史（後端夾在 1..1000） */
export const HISTORY_LINES = 1000
/** 這次沒有歷史、或讀取失敗之後，多久內不再要 */
export const HISTORY_COOLDOWN_MS = 5000
/** 離底部多少像素內算「在底部」 */
export const BOTTOM_SLACK = 2
/** 滾輪一格約三列：剛好在底部要看更舊的內容時，載入後往上讓出這麼多列，使用者才看得到歷史出現了 */
export const NUDGE_ROWS = 3

/**
 * 把後端給的「歷史＋畫面」文字組成要寫給 xterm 的內容。最後 meta.rows 行是目前畫面，在那之前的都是歷史。
 * 輸出：清掉重畫、全部行用 CRLF 接起來、游標放回畫面裡的位置（要加上歷史行數）。
 * 行數不足 rows（沒有歷史、或資料不完整）：histCount＝0，totalRows＝rows。
 */
export function historyToWrite(text, meta) {
  // 和 frameToWrite 一樣：整份最後多一個裸換行，先去掉這一個，再去掉最後一列的結尾，剩下的就是一列一個元素
  const full = String(text ?? '').replace(/\r?\n/g, '\r\n').replace(/(\r\n)$/, '')
  const lines = full.split('\r\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const rows = Number(meta?.rows)
  const hasRows = Number.isInteger(rows) && rows > 0
  const histCount = hasRows && lines.length > rows ? lines.length - rows : 0
  const totalRows = hasRows ? Math.max(rows, lines.length) : Math.max(1, lines.length)
  const body = lines.join('\r\n').replace(/(\r\n)+$/, '')
  const x = Math.max(0, Number(meta?.cursor_x) || 0)
  const y = Math.max(0, Number(meta?.cursor_y) || 0)
  const row = Math.min(totalRows, y + histCount + 1)
  return { data: `\x1b[0m\x1b[H\x1b[2J${body}\x1b[0m\x1b[${row};${x + 1}H`, histCount, totalRows }
}

/** 滾輪事件要不要去要歷史：往上滾，而且外層已經在最頂（包含內容沒超過容器、本來就捲不動） */
export function wheelWantsHistory({ deltaY, scrollTop }) {
  return Number(deltaY) < 0 && Number(scrollTop) <= 0
}

/** 捲動事件要不要去要歷史：人（不是程式自己設的位置）捲到離底部超過 2px */
export function scrollWantsHistory({ scrollTop, max, mine }) {
  return !mine && scrollTop < max - BOTTOM_SLACK
}

/** 在底部附近嗎 */
export function atBottom(scrollTop, max) {
  return scrollTop >= max - BOTTOM_SLACK
}

/**
 * 歷史載入後外層的 scrollTop：讓原本看到的畫面部分留在原處，歷史出現在上方（舊位置加上歷史列數乘列高）。
 * 例外：載入前就在底部（要看更舊的內容才觸發），照公式會剛好落在底部、馬上被當成「回到底部」，
 * 所以往上讓出 NUDGE_ROWS 列。結果夾在 0..newMax。
 */
export function historyScrollTop({ oldTop, oldMax, histCount, rowHeight, newMax }) {
  let top = oldTop + histCount * rowHeight
  if (oldTop >= oldMax - BOTTOM_SLACK) top -= NUDGE_ROWS * rowHeight
  return Math.min(Math.max(0, newMax), Math.max(0, top))
}

export function createHistory({ cooldownMs = HISTORY_COOLDOWN_MS } = {}) {
  let state = 'live', token = 0, coolAt = -Infinity, latest = null
  return {
    state: () => state,
    frozen: () => state === 'frozen',
    loading: () => state === 'loading',
    latest: () => latest,
    request(now = 0) {
      if (state !== 'live' || sinceMs(coolAt, now) < cooldownMs) return 0
      state = 'loading'
      return ++token
    },
    loaded(t, histCount, now = 0) {
      if (state !== 'loading' || t !== token) return false
      if (!(histCount > 0)) { state = 'live'; coolAt = now; return false }
      state = 'frozen'
      return true
    },
    failed(t, now = 0) {
      if (state !== 'loading' || t !== token) return
      state = 'live'
      coolAt = now
    },
    frame(f) {
      latest = f
      return state !== 'frozen'
    },
    release() {
      const was = state
      if (state !== 'live') token++   // 載入中的那次作廢
      state = 'live'
      return was === 'frozen' ? latest : null
    },
  }
}
