export const EXPLORE_VERSION = 1
export const EXPLORE_MAX_BYTES = 256 * 1024
export const POINTS_MAX = 5
export const PLATFORMS = Object.freeze(['desktop', 'phone', 'web'])
const LISTS = Object.freeze({ news: 300, products: 300, ads: 60 })
const CATS_MAX = 12

const KEY = /^[a-z0-9_-]{1,40}$/
const IMAGE = /^\/explore\/img\/[a-z0-9][a-z0-9_-]{0,60}\.(webp|png)$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOMENT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/
const DAY_MS = 86400000
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export const isDay = s => {
  if (typeof s !== 'string' || !DAY.test(s)) return false
  const at = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === s
}
const momentAt = (s, days) => {
  if (isDay(s)) return Date.parse(`${s}T00:00:00+08:00`) + days * DAY_MS
  const m = typeof s === 'string' ? MOMENT.exec(s) : null
  return m && isDay(m[1]) ? Date.parse(s) : NaN
}
export const startAt = x => momentAt(x.start, 0)
export const endAt = x => (x.end ? momentAt(x.end, 1) : Infinity)
export const timePhase = (x, now) => (now < startAt(x) ? 'scheduled' : now < endAt(x) ? 'live' : 'ended')
export const itemState = (status, x, now) => (status === 'listed' ? timePhase(x, now) : status)
export const isPublicHttps = s => {
  if (typeof s !== 'string' || !s || s.length > 1000 || /\s/.test(s) || CONTROL.test(s) || !URL.canParse(s)) return false
  const u = new URL(s)
  return u.protocol === 'https:' && !u.username && !u.password && /[a-z]$/i.test(u.hostname) && u.hostname.includes('.')
}
export const localDay = (now = Date.now()) => {
  const d = new Date(now)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

const words = (x, field, max, { empty = false } = {}) => {
  const v = x[field]
  if (v === undefined || v === null || v === '') return empty ? '' : `少了 ${field}`
  if (typeof v !== 'string' || CONTROL.test(v)) return `${field} 要是一行文字`
  if (!v.trim()) return `少了 ${field}`
  return [...v].length > max ? `${field} 超過 ${max} 個字` : ''
}

function commonProblems(x) {
  const out = [words(x, 'title', 60), words(x, 'lang', 12)]
  if (typeof x.key !== 'string' || !KEY.test(x.key)) out.push('key 只收小寫英數和 - _，40 個字內')
  if (!isPublicHttps(x.url)) out.push('網址只收 https')
  if (Number.isNaN(startAt(x))) out.push('start 要是真的日期，或帶時區的時間')
  if (Number.isNaN(endAt(x))) out.push('end 要是真的日期，或帶時區的時間')
  else if (endAt(x) <= startAt(x)) out.push('下架時間要晚於上架時間')
  if (x.image !== undefined && x.image !== '' && !(typeof x.image === 'string' && IMAGE.test(x.image))) out.push('image 只收 /explore/img/ 底下的 webp 或 png')
  if (x.platforms !== undefined && !(Array.isArray(x.platforms) && x.platforms.length && x.platforms.every(p => PLATFORMS.includes(p)))) out.push(`platforms 只收 ${PLATFORMS.join('、')}`)
  return out
}

const inCats = (x, cats) => (cats.some(c => c.key === x.category) ? '' : `分類「${x.category ?? ''}」不在清單裡`)

const KINDS = Object.freeze({
  news: (x, cats) => [
    words(x, 'summary', 160), words(x, 'source', 40), words(x, 'source_lang', 12), inCats(x, cats.news),
    x.source_date === '' || isDay(x.source_date) ? '' : 'source_date 要是真的日期；原文沒寫就留空字串',
    x.points === undefined || (Array.isArray(x.points) && x.points.length <= POINTS_MAX && x.points.every(p => !words({ p }, 'p', 160))) ? '' : `points 最多 ${POINTS_MAX} 條，每條 160 個字內`,
  ],
  products: (x, cats) => [
    words(x, 'shop', 40), words(x, 'currency', 3), inCats(x, cats.products),
    Number.isFinite(x.price) && x.price >= 0 ? '' : 'price 要是數字',
    typeof x.affiliate === 'boolean' ? '' : 'affiliate 要寫 true 或 false',
  ],
  ads: x => [words(x, 'shop', 40), words(x, 'sub', 60), words(x, 'cta', 6)],
})

export const itemProblems = (kind, x, cats) => (x && typeof x === 'object' && !Array.isArray(x) ? [...commonProblems(x), ...KINDS[kind](x, cats)].filter(Boolean) : ['不是一筆資料'])

const catProblem = c => (c && typeof c === 'object' ? [KEY.test(c.key ?? '') ? '' : '分類的 key 不對', words(c, 'label', 12), words(c, 'sub', 24, { empty: true })].find(Boolean) ?? '' : '不是一個分類')
const catsOf = raw => (Array.isArray(raw) ? raw.slice(0, CATS_MAX) : []).filter(c => !catProblem(c)).filter((c, i, all) => all.findIndex(o => o.key === c.key) === i)
  .map(c => ({ key: c.key, label: c.label, sub: c.sub ?? '' }))
const allCats = doc => ({ news: catsOf(doc.news_categories), products: catsOf(doc.product_categories) })

const headProblems = doc => (!doc || typeof doc !== 'object' || Array.isArray(doc) ? ['不是一份內容檔'] : [
  doc.version === EXPLORE_VERSION ? '' : `version 要是 ${EXPLORE_VERSION}`,
  Number.isInteger(doc.rev) && doc.rev > 0 ? '' : 'rev 要是正整數',
  typeof doc.published_at === 'string' && !Number.isNaN(Date.parse(doc.published_at)) ? '' : 'published_at 不是時間',
].filter(Boolean))

const overlap = (a, b) => startAt(a) < endAt(b) && startAt(b) < endAt(a) && PLATFORMS.some(p => [a, b].every(x => !x.platforms || x.platforms.includes(p)))

export const textBytes = s => new TextEncoder().encode(s).length

function sizeProblems(doc) {
  const size = textBytes(JSON.stringify(doc, null, 1))
  return size > EXPLORE_MAX_BYTES ? [`整份 ${Math.ceil(size / 1024)} KB，超過 ${EXPLORE_MAX_BYTES / 1024} KB，要先下架一些`] : []
}

export function publishProblems(doc) {
  const head = headProblems(doc)
  if (head.length) return head
  const out = sizeProblems(doc), cats = allCats(doc)
  for (const [field, name] of [['news_categories', 'news'], ['product_categories', 'products']]) {
    if (!Array.isArray(doc[field]) || doc[field].length !== cats[name].length) out.push(`${field} 有一項不對、重複，或超過 ${CATS_MAX} 項`)
  }
  const seen = new Set()
  for (const kind of Object.keys(LISTS)) {
    const list = doc[kind]
    if (!Array.isArray(list)) { out.push(`少了 ${kind}`); continue }
    if (list.length > LISTS[kind]) out.push(`${kind} 超過 ${LISTS[kind]} 筆`)
    for (const [i, x] of list.entries()) {
      const at = `${kind} 第 ${i + 1} 筆${x?.key ? `（${x.key}）` : ''}`
      for (const p of itemProblems(kind, x, cats)) out.push(`${at}：${p}`)
      if (x?.sample) out.push(`${at}：這是範例，不能上架`)
      if (seen.has(x?.key)) out.push(`${at}：key 跟別筆重複`)
      seen.add(x?.key)
    }
  }
  const ads = (Array.isArray(doc.ads) ? doc.ads : []).filter(a => !itemProblems('ads', a, cats).length)
  ads.forEach((a, i) => ads.slice(i + 1).forEach(b => { if (overlap(a, b)) out.push(`廣告 ${a.key} 和 ${b.key} 的時間重疊，同一時間只能放一則`) }))
  return out
}

const shownNow = (x, { now, platform, samples }) => timePhase(x, now) === 'live' && (!x.platforms || x.platforms.includes(platform)) && (samples || !x.sample)

function pick(doc, kind, cats, when) {
  const seen = new Set(), dropped = [], out = []
  for (const x of Array.isArray(doc[kind]) ? doc[kind].slice(0, LISTS[kind]) : []) {
    const bad = itemProblems(kind, x, cats)
    if (bad.length) { dropped.push(`${kind} ${x?.key ?? ''}：${bad[0]}`); continue }
    if (seen.has(x.key) || !shownNow(x, when)) continue
    seen.add(x.key)
    out.push(x)
  }
  return { out, dropped }
}

const newest = list => list.map((x, i) => ({ x, i, at: startAt(x) })).sort((a, b) => b.at - a.at || a.i - b.i).map(o => o.x)
const usedCats = (cats, list) => cats.filter(c => list.some(x => x.category === c.key))

export function readExplore(text, { now = Date.now(), platform = 'desktop', samples = false } = {}) {
  let doc
  try { doc = JSON.parse(text) } catch (e) { return { ok: false, why: `不是 JSON：${String(e?.message ?? e)}` } }
  const head = headProblems(doc)
  if (head.length) return { ok: false, why: head.join('、') }
  const cats = allCats(doc), when = { now, platform, samples }
  const news = pick(doc, 'news', cats, when), products = pick(doc, 'products', cats, when), ads = pick(doc, 'ads', cats, when)
  return {
    ok: true, rev: doc.rev,
    ad: ads.out[0] ?? null,
    news: newest(news.out).map(x => ({ ...x, points: x.points ?? [] })),
    products: products.out,
    newsCats: cats.news,
    productCats: usedCats(cats.products, products.out),
    dropped: [...news.dropped, ...products.dropped, ...ads.dropped],
  }
}
