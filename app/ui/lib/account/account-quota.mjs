import { t } from '../i18n/t.mjs'

export { STALE_MS } from '../core/freshness.mjs'
export const QUOTA_NOTE = '額度是各台電腦上次讀到的數字。'

export const PLAN_UNKNOWN = '方案未知'
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']
const two = n => String(n).padStart(2, '0')

const MINUTES_BELOW_MS = 6 * 3600_000
const MINUTE_STEP = 5

function hoursLeft(ms) {
  if (ms >= MINUTES_BELOW_MS) return { hours: Math.round(ms / 3600_000), minutes: 0 }
  const total = Math.max(60, Math.round(ms / 60_000 / MINUTE_STEP) * MINUTE_STEP)
  return { hours: Math.floor(total / 60), minutes: total % 60 }
}

const hoursText = left => (left.minutes ? t('quota.reset_hours_minutes', left) : `約 ${left.hours} 小時後重置`)

export function resetWhen(resetAt, now = Date.now()) {
  const t = Date.parse(typeof resetAt === 'string' ? resetAt : '')
  if (!Number.isFinite(t)) return ''
  const ms = t - now
  if (ms <= 0) return ''
  if (ms < 3600_000) return `約 ${Math.min(59, Math.max(1, Math.round(ms / 60_000)))} 分鐘後重置`
  if (ms <= 24 * 3600_000) return hoursText(hoursLeft(ms))
  const d = new Date(t), n = new Date(now)
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400_000)
  if (days >= 7) return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())} 重置`
  return `${WEEKDAYS[d.getDay()]} ${two(d.getHours())}:${two(d.getMinutes())} 重置`
}

/** 一條額度條：{ key, label, pct, reset, expired }。reset＝這條自己的重置時間（空＝不寫）；expired＝重置時間已過（畫面不寫舊百分比） */
export function quotaBar(key, label, p, resetAt, now = Date.now()) {
  const reset = resetWhen(resetAt, now)
  const t = Date.parse(typeof resetAt === 'string' ? resetAt : '')
  return { key, label, pct: p, reset, expired: Number.isFinite(t) && t <= now }
}

/** 方案 → 給人看的名字：claude_max「Max」、pro「Pro」、claude_max_20x「Max 20x」；有空白或大寫的（例如「Google AI Pro」）照舊 */
export function planLabel(plan) {
  const s = typeof plan === 'string' ? plan.trim() : ''
  if (!s || /[\sA-Z]/.test(s) || !/^[a-z0-9_-]+$/.test(s)) return s
  const words = s.replace(/^(claude|chatgpt|openai|anthropic)[_-]/, '').split(/[_-]+/).filter(Boolean)
  return words.map(w => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ')
}

// ---- 電腦版設定頁的額度條（#374）：5 小時、每週兩條剩餘百分比，重置時間寫「約 N 小時後」 ----
export const NO_QUOTA_TEXT = '沒有額度資料'   // Codex、Grok 沒有額度回報

/** 重置時間 → 「約 N 小時後重置」（不到 1 小時寫「不到 1 小時後重置」；已過或沒有就空字串）。who＝哪一條的（例如「5 小時額度」），放在最前面 */
export function resetIn(resetAt, now = Date.now(), who = '') {
  const t = Date.parse(resetAt ?? '')
  if (!Number.isFinite(t) || t <= now) return ''
  const h = Math.round((t - now) / 3600_000)
  return `${who}${h < 1 ? '不到 1 小時後重置' : `約 ${h} 小時後重置`}`
}

/** 沒有額度數字時寫什麼（電腦與手機同一份，#1879、#1883）。登入過期＝本機判斷或 Claude 回 401；查詢太頻繁＝429；暫時查不到＝其他連線問題 */
export const QUOTA_LINES = Object.freeze({
  unread: '額度讀不到',
  reading: '讀取中',
  loginExpired: '登入過期，用這個帳號開一次 Claude 就會恢復',
  rateLimited: '查詢太頻繁，稍後再試',
  unavailable: '暫時查不到',
  // 某一台電腦讀不到額度時，那一台的設備列多一行的字（#3196；電腦與手機同一份，由 account-roster.mjs 的 accountDeviceRows 組成 quotaNote）。
  // 前四句各自說原因與接下來會怎樣（會自己重試，或使用者要做什麼）；有最後成功的時間時，後面接「，最後成功讀到是 N 小時前」。
  // 登入過期這句是從別台看的（出現在那一台的設備列上），所以要寫「在那台」；上面 loginExpired 是看自己這台，不寫「那台」，兩句不共用
  failTimeout: '額度暫時讀不到（連線逾時，會自動重試）',
  failRateLimited: '額度暫時讀不到（查詢太頻繁，會自動重試）',
  failLoginExpired: '額度暫時讀不到（登入過期，在那台用這個帳號開一次 Claude 就會恢復）',
  failUnavailable: '額度暫時讀不到（Claude 暫時沒有回應，會自動重試）',
  lastOk: '最後成功讀到是',
})
