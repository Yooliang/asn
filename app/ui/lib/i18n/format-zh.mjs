import { t } from './t.mjs'

const WEEK = ['日', '一', '二', '三', '四', '五', '六']
const DAY_MS = 86400000
const pad2 = n => String(n).padStart(2, '0')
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

export function checkTimeText(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms), time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return daysAgo(ms, now) === 0 ? t('time.today_at', { time }) : `${d.getMonth() + 1}/${d.getDate()} ${time}`
}
