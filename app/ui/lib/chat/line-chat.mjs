// LINE 外觀的對話區純邏輯（0.2.22，#1449 第二張）：時間文字、已讀文字、日期膠囊、連續訊息。
// 只算文字與旗標；畫面只在外觀是 LINE 時才用（lib/chat/chatpane.mjs）。例外是 sysLine（#3093）：系統小字三套外觀都經它。
import { readLabel } from '../mobile/mobile-rooms.mjs'
import { tierOf } from './sent-status.mjs'
import { fmt } from './text.mjs'

export const CONT_GAP_MS = 10 * 60 * 1000
const WEEK = ['日', '一', '二', '三', '四', '五', '六']
const num = t => (typeof t === 'number' ? t : Date.parse(t))
const dayKey = t => { const d = new Date(num(t)); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() }
export const sameDay = (a, b) => dayKey(a) === dayKey(b)
export const DAY_CHECK_MS = 60_000

export function clockLabel(t) {
  const d = new Date(num(t))
  if (Number.isNaN(d.getTime())) return ''
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, '0')
  return `${h < 12 ? '上午' : '下午'} ${h % 12 || 12}:${m}`
}

const timed = t => num(t) > 0

export function sysLine(m, isLine) {
  if (!m.text || !timed(m.t)) return m.text
  return `${isLine ? clockLabel(m.t) : fmt(m.t).padStart(5, '0')}　${m.text}`
}

export function dayPillText(t, now = Date.now()) {
  if (!Number.isFinite(num(t))) return ''
  const k = dayKey(t), today = dayKey(now)
  if (k === today) return '今日'
  const y = new Date(num(now)); y.setDate(y.getDate() - 1)
  if (k === dayKey(y.getTime())) return '昨日'
  const d = new Date(num(t))
  const md = `${d.getMonth() + 1}/${d.getDate()}`
  return d.getFullYear() === new Date(num(now)).getFullYear() ? md : `${d.getFullYear()}/${md}`
}

/**
 * 自己寄出訊息旁的狀態文字（只認後台真的回報過的資料，不拿「已送出」冒充已讀）：
 * 一對一：已送達 ✓；對方讀過或已回覆「已讀」；其餘（只是已送出）不顯示。
 * 群組：沿用既有的「已讀 N」「全部已讀」（資料是後台的 reads）。
 */
export function sentStateText(m, isRoom) {
  if (!m || m.k !== 'me') return ''
  if (isRoom) return readLabel(m.rd)
  const tier = tierOf(m)
  if (tier === 'delivered') return '✓'
  if (tier === 'read' || tier === 'replied') return '已讀'
  return ''
}

const speakerOf = (m, friendNick) => (m.k === 'me' ? '\u0000me' : String(m.who || friendNick || ''))

/**
 * 逐則算 LINE 版面要的旗標（回傳陣列，與 log 一一對應）：
 *  cont：與上一則同一人、同一天、間隔不長 → 省略頭像與名字（系統提示那一格沒有，而且會打斷連續）
 *  pill：這一列是新的一天的第一列時的日期標籤文字（今日、昨日、M/D、跨年加年份）；有時間的系統提示也算一列（#3093）
 */
export function lineRows(log, { now = Date.now(), friendNick = '' } = {}) {
  const out = []
  let prev = null, day = null
  const pillFor = t => {
    const k = dayKey(t)
    if (k === day) return ''
    day = k
    return dayPillText(t, now)
  }
  for (const m of Array.isArray(log) ? log : []) {
    if (!m || m.k === 'sys' || m.k === 'local') { out.push(m && timed(m.t) ? { pill: pillFor(m.t) } : {}); prev = null; continue }
    const sameDay = prev && Number.isFinite(num(m.t)) && dayKey(prev.t) === dayKey(m.t)
    const cont = Boolean(sameDay && prev.k === m.k && speakerOf(prev, friendNick) === speakerOf(m, friendNick) && (prev.from ?? '') === (m.from ?? '')
      && Math.abs(num(m.t) - num(prev.t)) <= CONT_GAP_MS)
    out.push({ cont, pill: pillFor(m.t) })
    prev = m
  }
  return out
}

/**
 * 清單列右上角的最後往來時間（#1449 第三張）：今天「下午 3:52」、昨天「昨天」、六天內「星期三」、更早「11/10」（跨年「2025/12/31」）。
 * 沒有時間（0、空、不是時間）回空字串，畫面就不顯示。
 */
export function listTimeText(t, now = Date.now()) {
  const n = num(t)
  if (!Number.isFinite(n) || n <= 0) return ''
  const d = new Date(n), today = new Date(num(now))
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000)
  if (days <= 0) return clockLabel(n)
  if (days === 1) return '昨天'
  if (days < 7) return `星期${WEEK[d.getDay()]}`
  return d.getFullYear() === today.getFullYear() ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export const COMPOSE_MAX_LINES = 6

/**
 * 輸入框隨字數變高（#1449 13b）：內容高度（scrollHeight，含上下內距）→ 實際高度與是否要內部捲動。
 * lineH＝一行的高度、extra＝上下內距與邊框（scrollHeight 不含邊框時另外加 border）。最少一行、最多 maxLines 行，超過就固定高度並捲動。
 */
export function composeFieldHeight(scrollH, { lineH = 22, extra = 18, border = 0, maxLines = COMPOSE_MAX_LINES } = {}) {
  const min = lineH + extra + border, max = maxLines * lineH + extra + border
  const want = (Number.isFinite(scrollH) ? scrollH : min) + border
  const height = Math.min(max, Math.max(min, Math.ceil(want)))
  return { height, scroll: want > max }
}

const cssGrows = () => globalThis.CSS?.supports?.('field-sizing', 'content') === true

export function fitField(el, line = false) {
  const cs = getComputedStyle(el), px = k => parseFloat(cs[k]) || 0
  if (line) {
    el.style.height = '0px'
    const r = composeFieldHeight(el.scrollHeight, { lineH: px('lineHeight') || 22, extra: px('paddingTop') + px('paddingBottom'), border: px('borderTopWidth') + px('borderBottomWidth') })
    el.style.height = r.height + 'px'; el.style.overflowY = r.scroll ? 'auto' : 'hidden'
    return
  }
  if (el.style.height || el.style.overflowY) { el.style.height = ''; el.style.overflowY = '' }
  if (!cssGrows() && px('maxHeight') > 0) {
    el.style.height = '0px'
    el.style.height = el.scrollHeight + px('borderTopWidth') + px('borderBottomWidth') + 'px'
  }
}
