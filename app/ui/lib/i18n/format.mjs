import { currentLang } from './lang.mjs'
import { t } from './t.mjs'
import { checkTimeText, clockLabel, dayPillText, daysAgo, listTimeText, msOf, sameYear } from './format-zh.mjs'
import { clockText, dayText, formatTokenCount, stampFull } from '../usage/usage-format.mjs'
import { fmt, fmtDate } from '../chat/text.mjs'
import { isPositive } from '../core/value.mjs'

const compactEn = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const TIME = Object.freeze({ hour: 'numeric', minute: '2-digit' })
const DAY = Object.freeze({ month: 'short', day: 'numeric' })
const FULL_DAY = Object.freeze({ ...DAY, year: 'numeric' })

const isEn = () => currentLang() === 'en'
const enText = (at, parts) => {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en', parts)
}
const enDay = (at, now) => enText(at, sameYear(at, now) ? DAY : FULL_DAY)

export function formatCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return ''
  return isEn() ? compactEn.format(Math.floor(n)) : formatTokenCount(n)
}

export const formatTime = at => (isEn() ? enText(at, TIME) : fmt(at))
export const formatDateTime = at => (isEn() ? enText(at, { ...FULL_DAY, ...TIME }) : fmtDate(at))
export const formatClock = at => (isEn() ? enText(msOf(at), TIME) : clockLabel(at))

export function formatDayTag(at, now = Date.now()) {
  if (!isEn()) return dayPillText(at, now)
  if (!Number.isFinite(msOf(at))) return ''
  const days = daysAgo(at, now)
  if (days === 0) return t('time.day_today')
  return days === 1 ? t('time.day_yesterday') : enDay(msOf(at), now)
}

export function formatListTime(at, now = Date.now()) {
  if (!isEn()) return listTimeText(at, now)
  const ms = msOf(at)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const days = daysAgo(ms, now)
  if (days <= 0) return enText(ms, TIME)
  if (days === 1) return t('time.yesterday')
  return days < 7 ? enText(ms, { weekday: 'long' }) : enDay(ms, now)
}

export function formatCheckTime(ms, now = Date.now()) {
  if (!isEn()) return checkTimeText(ms, now)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return daysAgo(ms, now) === 0 ? t('time.today_at', { time: enText(ms, TIME) }) : enText(ms, { ...DAY, ...TIME })
}

const nowOr = now => (isPositive(now) ? now : Date.now())
export const formatUsageClock = ms => (isEn() ? (isPositive(ms) ? enText(ms, TIME) : '') : clockText(ms))
export const formatUsageDay = (ms, now) => (isEn() ? (isPositive(ms) ? enDay(ms, nowOr(now)) : '') : dayText(ms, now))
export function formatUsageStamp(ms, now) {
  if (!isEn()) return stampFull(ms, now)
  if (!isPositive(ms)) return ''
  return enText(ms, sameYear(ms, nowOr(now)) ? { ...DAY, ...TIME } : FULL_DAY)
}
