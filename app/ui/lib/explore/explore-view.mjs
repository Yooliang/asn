import { t } from '../i18n/t.mjs'
import { localDay } from './explore-content.mjs'

export const EXPLORE_ALL = 'all'
export const LEAD_ROWS = Object.freeze({ phone: 5, wide: 3 })
export const HOME_GOODS = 4

const NEWS_ICON = Object.freeze({ ai: 'news', learn: 'guide', asn: 'restart' })
const GOODS_ICON = Object.freeze({ food: 'cake', life: 'home', digital: 'plug', course: 'guide', ai: 'model', stationery: 'rename' })
export const newsIcon = key => NEWS_ICON[key] ?? 'news'
export const goodsIcon = key => GOODS_ICON[key] ?? 'bag'

const OWN = ['https://myasn.app/', 'https://demo.myasn.app/', 'https://github.com/Yooliang/asn/']
export const isOwnSource = url => OWN.some(p => String(url ?? '').startsWith(p))

const dayNumber = s => Math.round(Date.parse(`${s}T00:00:00Z`) / 86400000)
const weekday = n => [t('explore.weekday_0'), t('explore.weekday_1'), t('explore.weekday_2'), t('explore.weekday_3'), t('explore.weekday_4'), t('explore.weekday_5'), t('explore.weekday_6')][n]
export function exploreDay(day, now = Date.now()) {
  if (!day) return ''
  const today = localDay(now), ago = dayNumber(today) - dayNumber(day)
  if (ago <= 0) return ago === 0 ? t('explore.today') : dateText(day, today)
  if (ago === 1) return t('explore.yesterday')
  if (ago < 7) return weekday(new Date(`${day}T00:00:00Z`).getUTCDay())
  return dateText(day, today)
}
function dateText(day, today) {
  const [y, m, d] = day.split('-').map(Number)
  return y === Number(today.slice(0, 4)) ? t('explore.month_day', { m, d }) : t('explore.year_month_day', { y, m, d })
}

export const priceText = (price, currency) => `${currency === 'TWD' ? 'NT$' : currency} ${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(price)}`

export const newsMeta = (x, cats, now) => [cats.find(c => c.key === x.category)?.label, x.source, exploreDay(x.source_date, now)].filter(Boolean).join('・')

export const exploreCats = data => [{ key: EXPLORE_ALL, label: t('explore.all'), sub: t('explore.all_sub'), icon: 'tiles' }, ...(data?.newsCats ?? []).map(c => ({ ...c, icon: newsIcon(c.key) }))]

export const exploreNews = (data, cat) => (data?.news ?? []).filter(x => cat === EXPLORE_ALL || x.category === cat)
export const goodsOf = (data, cat = '') => (data?.products ?? []).filter(x => !cat || x.category === cat)
export const hasAffiliate = list => list.some(x => x.affiliate)

export function exploreNote(st) {
  if (st.data) return st.failed ? { kind: 'unreadable', text: t('explore.offline_kept'), retry: true } : null
  if (st.failed && !st.busy) return { kind: 'unreadable', text: t('explore.load_failed'), retry: true }
  return { kind: 'busy', text: '', retry: false }
}
