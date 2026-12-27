import { codexManageOn } from '../core/flags.mjs'
import { t } from '../i18n/t.mjs'

const whoHandsOver = () => (codexManageOn() ? t('handoff.either') : t('handoff.with_pi'))
export const handoffHelp = () => t('handoff.quota_help', { who: whoHandsOver() })
export const autoHandoverWho = () => t('settings.auto_handover_who', { who: whoHandsOver() })

export const COMPACT_N_MIN = 2
export const COMPACT_N_MAX = 10
export const COMPACT_N_DEFAULT = 3

/** 夾在 2～10；不是數字就用 fallback（呼叫端給目前的值），fallback 也不合就是 3 */
export function clampCompactN(v, fallback = COMPACT_N_DEFAULT) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return Number.isInteger(fallback) ? Math.min(Math.max(fallback, COMPACT_N_MIN), COMPACT_N_MAX) : COMPACT_N_DEFAULT
  return Math.min(Math.max(Math.round(n), COMPACT_N_MIN), COMPACT_N_MAX)
}

export const COMPACT_QUOTA_MIN = 50
export const COMPACT_QUOTA_MAX = 99
export const COMPACT_QUOTA_DEFAULT = 98

export function clampCompactQuota(v, fallback = COMPACT_QUOTA_DEFAULT) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return Number.isInteger(fallback) ? Math.min(Math.max(fallback, COMPACT_QUOTA_MIN), COMPACT_QUOTA_MAX) : COMPACT_QUOTA_DEFAULT
  return Math.min(Math.max(Math.round(n), COMPACT_QUOTA_MIN), COMPACT_QUOTA_MAX)
}
