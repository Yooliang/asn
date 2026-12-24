import { t } from '../i18n/t.mjs'
import { QUOTA_LINES } from './account-quota.mjs'
import { LOGIN_LOST_TEXT, ROSTER_TEXT, SUB_LAPSED_TEXT, isFiveHourWindow } from './account-roster.mjs'

export const RING_WARN_BELOW = 30
export const RING_LOW_BELOW = 10
export const RING_TEXT = Object.freeze({ blank: '—' })
const SHORT_REASON = 8

export const RING_R = 44
export const RING_C = 2 * Math.PI * RING_R
export const arcOf = pct => { const len = (RING_C * pct) / 100; return `${len.toFixed(2)} ${(RING_C - len).toFixed(2)}` }

export const ringLevel = pct => (pct < RING_LOW_BELOW ? 'low' : pct < RING_WARN_BELOW ? 'mid' : 'ok')

const clampPct = n => Math.max(0, Math.min(100, Math.round(Number(n))))

const part = b => {
  const pct = clampPct(b.pct)
  return { label: b.label, pct, level: ringLevel(pct), reset: b.reset ?? '', aria: t('quota_ring.aria', { window: b.label, pct }) }
}

const blank = (title, sub = '', extra = {}) => ({ kind: 'blank', title, sub, aria: [title, sub].filter(Boolean).join(t('quota_ring.separator')), stale: true, note: '', ...extra })

function blankFor(quota) {
  const text = typeof quota?.text === 'string' && quota.text ? quota.text : QUOTA_LINES.unread
  if (text === ROSTER_TEXT.resetPending) {
    const [title, ...rest] = text.split(/，|, /)
    return blank(title, rest.join(t('quota_ring.separator')))
  }
  return Array.from(text).length <= SHORT_REASON ? blank(text) : blank('', text)
}

const liveBars = quota => (Array.isArray(quota?.bars) ? quota.bars : []).filter(b => b && !b.expired && Number.isFinite(Number(b.pct)))

export function quotaRingView(quota, { loginLost = false, subLapsed = false } = {}) {
  if (loginLost) return blank(LOGIN_LOST_TEXT.quota)
  if (subLapsed) return blank('', SUB_LAPSED_TEXT.note)
  const bars = liveBars(quota)
  if (!bars.length) return blankFor(quota)
  const five = bars.find(b => isFiveHourWindow(b.key))
  const main = bars.find(b => b !== five) ?? five
  return {
    kind: 'ring', ring: part(main), bar: five && five !== main ? part(five) : null,
    stale: quota?.stale === true, note: typeof quota?.fiveNote === 'string' ? quota.fiveNote : '',
  }
}

export function quotaWallView(quota, flags = {}) {
  const view = quotaRingView(quota, flags)
  if (view.kind !== 'ring') return { kind: 'blank', stale: true }
  const least = liveBars(quota).map(part).reduce((a, b) => (b.pct < a.pct ? b : a))
  return { kind: 'ring', ring: least, stale: view.stale }
}
