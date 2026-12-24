import { currentLang } from './lang.mjs'
import { t } from './t.mjs'
import { checkTimeText, clockLabel, dayPillText, dayTimeText, daysAgo, fullTimeText, listTimeText, msOf, noticeTimeText, sameYear, unitsAgoText, uptimeText } from './format-zh.mjs'
import { clockText, dayText, formatTokenCount, stampFull } from '../usage/usage-format.mjs'
import { fmt, fmtDate } from '../chat/text.mjs'
import { isPositive } from '../core/value.mjs'

const compactEn = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const agoEn = new Intl.RelativeTimeFormat('en', { numeric: 'always' })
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

const isTime = at => !Number.isNaN(new Date(at).getTime())
export const formatDayTime = at => (!isTime(at) ? '' : isEn() ? enText(at, { ...DAY, ...TIME }) : dayTimeText(at))

export function formatNoticeTime(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms === 0) return ''
  if (!isEn()) return noticeTimeText(ms, now)
  return enText(ms, daysAgo(ms, now) === 0 ? TIME : { ...DAY, ...TIME })
}

export function formatFullTime(ms, zh = {}) {
  if (!isPositive(ms) || !isTime(ms)) return ''
  if (!isEn()) return fullTimeText(ms, zh)
  return enText(ms, { ...FULL_DAY, ...(zh.time === false ? {} : TIME), ...(zh.seconds ? { second: '2-digit' } : {}), timeZone: zh.timeZone })
}

const nowOr = now => (isPositive(now) ? now : Date.now())
export const formatUsageClock = ms => (isEn() ? (isPositive(ms) ? enText(ms, TIME) : '') : clockText(ms))
export const formatUsageDay = (ms, now) => (isEn() ? (isPositive(ms) ? enDay(ms, nowOr(now)) : '') : dayText(ms, now))
export function formatUsageStamp(ms, now) {
  if (!isEn()) return stampFull(ms, now)
  if (!isPositive(ms)) return ''
  return enText(ms, sameYear(ms, nowOr(now)) ? { ...DAY, ...TIME } : FULL_DAY)
}

export const formatUnitsAgo = (n, unit) => (isEn() ? agoEn.format(-n, unit) : unitsAgoText(n, unit))

export const formatMinutesAgo = min => (min < 1 ? t('time.under_minute_ago') : formatUnitsAgo(min, 'minute'))

export function formatAgo(at, now = Date.now()) {
  const ms = Date.parse(at ?? '')
  if (!Number.isFinite(ms)) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 3600) return formatMinutesAgo(Math.floor(s / 60))
  return s < 86400 ? formatUnitsAgo(Math.floor(s / 3600), 'hour') : formatUnitsAgo(Math.floor(s / 86400), 'day')
}

export function formatAge(ms) {
  const m = Math.max(1, Math.round(ms / 60000)), h = Math.round(m / 60)
  if (m < 60) return formatUnitsAgo(m, 'minute')
  return h < 48 ? formatUnitsAgo(h, 'hour') : formatUnitsAgo(Math.round(h / 24), 'day')
}

export const justNow = () => t('time.just_now')

const enUnit = (n, unit) => n.toLocaleString('en', { style: 'unit', unit, unitDisplay: 'long' })
const enUptime = min => {
  if (min < 60) return enUnit(min, 'minute')
  const [big, small] = min < 1440 ? [['hour', 60], ['minute', 1]] : [['day', 1440], ['hour', 60]]
  return `${enUnit(Math.floor(min / big[1]), big[0])} ${enUnit(Math.floor((min % big[1]) / small[1]), small[0])}`
}

const minutesOpen = (startedMs, now) => (isPositive(startedMs) && Number.isFinite(now) ? Math.floor(Math.max(0, now - startedMs) / 60000) : null)

export function formatUptime(startedMs, now) {
  const min = minutesOpen(startedMs, now)
  if (min === null) return ''
  if (min < 1) return t('time.under_minute')
  return isEn() ? enUptime(min) : uptimeText(min)
}

export function formatOpenedAgo(startedMs, now) {
  const min = minutesOpen(startedMs, now)
  if (min === null) return ''
  return min < 1 ? t('time.opened_just_now') : t('time.opened_ago', { time: formatUptime(startedMs, now) })
}
