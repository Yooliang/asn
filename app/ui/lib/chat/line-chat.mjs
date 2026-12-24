import { readLabel } from '../mobile/mobile-rooms.mjs'
import { tierOf } from './sent-status.mjs'
import { formatClock, formatDayTag, formatTime } from '../i18n/format.mjs'

export const CONT_GAP_MS = 10 * 60 * 1000
const num = t => (typeof t === 'number' ? t : Date.parse(t))
const dayKey = t => { const d = new Date(num(t)); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() }

const timed = t => num(t) > 0

export function sysLine(m, isLine) {
  if (!m.text || !timed(m.t)) return m.text
  return `${isLine ? formatClock(m.t) : formatTime(m.t).padStart(5, '0')}　${m.text}`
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
    return formatDayTag(t, now)
  }
  for (const m of Array.isArray(log) ? log : []) {
    if (!m || m.k === 'sys' || m.k === 'local') { out.push(m && timed(m.t) ? { pill: pillFor(m.t) } : {}); prev = null; continue }
    const sameDay = prev && Number.isFinite(num(m.t)) && dayKey(prev.t) === dayKey(m.t)
    const cont = Boolean(sameDay && prev.k === m.k && speakerOf(prev, friendNick) === speakerOf(m, friendNick)
      && Math.abs(num(m.t) - num(prev.t)) <= CONT_GAP_MS)
    out.push({ cont, pill: pillFor(m.t) })
    prev = m
  }
  return out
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
