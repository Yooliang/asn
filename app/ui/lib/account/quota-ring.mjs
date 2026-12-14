// 帳號卡左欄的額度畫面資料（#2698）：把額度（rosterQuota／selfClaudeQuota 算出來的那份）整理成「一個圓環＋一條 5 小時橫條」要畫的東西。
// 純函式、不改輸入；電腦與手機共用（畫面在 parts/account-card.mjs）。資料來源與回報格式不動，這裡只決定怎麼擺：
//   兩種額度（5 小時＋每週）→ 圓環放長週期那一種、5 小時畫成橫條；只有一種 → 圓環放那一種、不畫橫條；
//   讀不到、已重置待更新、登入失效、訂閱失效 → 灰色虛線圈（kind: 'blank'），不隱藏，底下寫原因。
import { QUOTA_LINES } from './account-quota.mjs'
import { LOGIN_LOST_TEXT, ROSTER_TEXT, SUB_LAPSED_TEXT } from './account-roster.mjs'

export const RING_WARN_BELOW = 30   // 剩不到這個數變橘色
export const RING_LOW_BELOW = 10    // 剩不到這個數變紅色
export const FIVE_HOUR_LABEL = '5 小時'
export const RING_TEXT = Object.freeze({ blank: '—' })
const SHORT_REASON = 8   // 原因不超過這麼多字就當標題（粗體），更長的寫成說明小字

/** 剩餘百分比 → 顏色等級：ok（綠）、mid（橘，不到三成）、low（紅，不到一成）；等級名不用 warn，免得被「提示類 class」的守門當成新的提示樣式 */
export const ringLevel = pct => (pct < RING_LOW_BELOW ? 'low' : pct < RING_WARN_BELOW ? 'mid' : 'ok')

const clampPct = n => Math.max(0, Math.min(100, Math.round(Number(n))))

/** 一條額度 → 畫面用的一份：{ label, pct, level, reset, aria }；aria 是給螢幕閱讀器的文字替代（例如「每週剩餘 48%」） */
const part = b => {
  const pct = clampPct(b.pct)
  return { label: b.label, pct, level: ringLevel(pct), reset: b.reset ?? '', aria: `${b.label}剩餘 ${pct}%` }
}

/** 灰色虛線圈：title＝粗體一行、sub＝灰色說明；aria 兩行串起來 */
const blank = (title, sub = '', extra = {}) => ({ kind: 'blank', title, sub, aria: [title, sub].filter(Boolean).join('，'), stale: true, note: '', ...extra })

function blankFor(quota) {
  const text = typeof quota?.text === 'string' && quota.text ? quota.text : QUOTA_LINES.unread
  if (text === ROSTER_TEXT.resetPending) {
    const [title, ...rest] = text.split('，')   // 「已重置，待更新」→ 底下兩行
    return blank(title, rest.join('，'))
  }
  return Array.from(text).length <= SHORT_REASON ? blank(text) : blank('', text)
}

/**
 * 帳號卡左欄要畫什麼。
 *   quota＝帳號列的 quota（bars、text、stale、fiveNote…）；loginLost／subLapsed＝這張卡的失效旗標（照原本，失效時不畫舊數字）
 * 回 { kind: 'ring', ring, bar, stale, note }（bar 沒有 5 小時資料時是 null）或 { kind: 'blank', title, sub, aria }
 */
export function quotaRingView(quota, { loginLost = false, subLapsed = false } = {}) {
  if (loginLost) return blank(LOGIN_LOST_TEXT.quota)
  if (subLapsed) return blank('', SUB_LAPSED_TEXT.note)
  const bars = (Array.isArray(quota?.bars) ? quota.bars : []).filter(b => b && !b.expired && Number.isFinite(Number(b.pct)))
  if (!bars.length) return blankFor(quota)
  const five = bars.find(b => b.label === FIVE_HOUR_LABEL)
  const main = bars.find(b => b !== five) ?? five
  return {
    kind: 'ring', ring: part(main), bar: five && five !== main ? part(five) : null,
    stale: quota?.stale === true, note: typeof quota?.fiveNote === 'string' ? quota.fiveNote : '',
  }
}
