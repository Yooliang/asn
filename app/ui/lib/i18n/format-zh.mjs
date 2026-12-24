import { t } from './t.mjs'

const WEEK = ['日', '一', '二', '三', '四', '五', '六']
const UNIT = Object.freeze({ minute: '分鐘', hour: '小時', day: '天', month: '個月', year: '年' })
const DAY_MS = 86400000
const pad2 = n => String(n).padStart(2, '0')
const clock24 = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
const midnight = d => new Date(d.getFullYear(), d.getMonth(), d.getDate())

export const msOf = at => (typeof at === 'number' ? at : Date.parse(at))
export const daysAgo = (at, now) => Math.round((midnight(new Date(msOf(now))) - midnight(new Date(msOf(at)))) / DAY_MS)
export const sameYear = (at, now) => new Date(msOf(at)).getFullYear() === new Date(msOf(now)).getFullYear()

const dateText = (at, now) => {
  const d = new Date(msOf(at))
  const md = `${d.getMonth() + 1}/${d.getDate()}`
  return sameYear(at, now) ? md : `${d.getFullYear()}/${md}`
}

export function clockLabel(at) {
  const d = new Date(msOf(at))
  if (Number.isNaN(d.getTime())) return ''
  const h = d.getHours()
  return `${h < 12 ? '上午' : '下午'} ${h % 12 || 12}:${pad2(d.getMinutes())}`
}

export function dayPillText(at, now = Date.now()) {
  if (!Number.isFinite(msOf(at))) return ''
  const days = daysAgo(at, now)
  if (days === 0) return t('time.day_today')
  return days === 1 ? t('time.day_yesterday') : dateText(at, now)
}

export function listTimeText(at, now = Date.now()) {
  const ms = msOf(at)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const days = daysAgo(ms, now)
  if (days <= 0) return clockLabel(ms)
  if (days === 1) return t('time.yesterday')
  return days < 7 ? `星期${WEEK[new Date(ms).getDay()]}` : dateText(ms, now)
}

export const dayTimeText = at => {
  const d = new Date(at)
  return `${d.getMonth() + 1}/${d.getDate()} ${clock24(d)}`
}

export const noticeTimeText = (ms, now) => (daysAgo(ms, now) === 0 ? clock24(new Date(ms)) : dayTimeText(ms))

const PARTS = Object.freeze({ year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

export function fullTimeText(ms, { sep = '/', pad = false, time = true, seconds = false, timeZone } = {}) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en', { ...PARTS, timeZone }).formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  const day = [p.year, ...[p.month, p.day].map(n => (pad ? n.padStart(2, '0') : n))].join(sep)
  return time ? `${day} ${p.hour}:${p.minute}${seconds ? `:${p.second}` : ''}` : day
}

export function checkTimeText(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return daysAgo(ms, now) === 0 ? t('time.today_at', { time: clock24(new Date(ms)) }) : dayTimeText(ms)
}

export const unitsAgoText = (n, unit) => `${n} ${UNIT[unit]}前`

export function uptimeText(min) {
  if (min < 60) return `${min} 分鐘`
  if (min < 1440) return `${Math.floor(min / 60)} 小時 ${min % 60} 分`
  return `${Math.floor(min / 1440)} 天 ${Math.floor((min % 1440) / 60)} 小時`
}
