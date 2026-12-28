import { timeoutSignal } from './timeout-signal.mjs'
import { UNREADABLE_TEXT } from '../update/releases.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const SITE_CACHE_MS = 10 * 60 * 1000
export const SITE_MAX_ROWS = 40
export const SITE_MAX_ITEMS = 30
export const SITE_MAX_ITEM_CHARS = 400

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const cut = (v, n) => [...String(v).trim()].slice(0, n).join('')

export const releasesUrl = base => `${base.replace(/\/+$/, '')}/rest/v1/asn_site_releases?select=version,released_on,items,platforms&order=released_on.desc,version.desc&limit=${SITE_MAX_ROWS}`

export function parseReleases(rows) {
  if (!Array.isArray(rows)) throw new Error('回應不是陣列')
  return rows.slice(0, SITE_MAX_ROWS).filter(r => typeof r?.version === 'string' && VERSION.test(r.version)).map(r => ({
    version: r.version,
    date: typeof r.released_on === 'string' && DATE.test(r.released_on) ? r.released_on : '',
    lines: (Array.isArray(r.items) ? r.items : []).filter(x => typeof x === 'string').map(x => cut(x, SITE_MAX_ITEM_CHARS)).filter(Boolean).slice(0, SITE_MAX_ITEMS),
    platforms: (Array.isArray(r.platforms) ? r.platforms : []).filter(x => typeof x === 'string').map(x => cut(x, 20)).filter(Boolean).slice(0, 10),
  }))
}

export function createSiteReleases({ base, anon, fetchFn = (...a) => globalThis.fetch(...a), now = Date.now, log = console.warn }) {
  let cached = null
  return async ({ force = false } = {}) => {
    if (!force && cached && sinceMs(cached.at, now()) < SITE_CACHE_MS) return cached.rows
    try {
      const res = await fetchFn(releasesUrl(base), { headers: { apikey: anon, authorization: `Bearer ${anon}`, accept: 'application/json' }, signal: timeoutSignal(10_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const rows = parseReleases(await res.json())
      cached = { at: now(), rows }
      return rows
    } catch (e) {
      log('[ASN]', `版本紀錄讀取失敗：${String(e?.message ?? e)}`)
      throw new Error(UNREADABLE_TEXT)
    }
  }
}
