import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { EXPLORE_MAX_BYTES, localDay, readExplore, textBytes } from './explore-content.mjs'

export const EXPLORE_CACHE_KEY = 'asnExplore'
export const EXPLORE_GAP_MS = 5 * 60_000
export const EXPLORE_LOOK_MS = 60_000
export const EXPLORE_STAY_MS = 30 * 60_000

export const exploreCache = (storage = undefined) => ({
  load() {
    const raw = getLocal(EXPLORE_CACHE_KEY, storage)
    if (!raw) return null
    try {
      const v = JSON.parse(raw)
      return typeof v?.text === 'string' ? { etag: typeof v.etag === 'string' ? v.etag : '', text: v.text } : null
    } catch (e) { console.warn('[ASN]', `探索上次存的內容壞了，重新拿：${String(e?.message ?? e)}`); return null }
  },
  save: ({ etag, text }) => setLocal(EXPLORE_CACHE_KEY, JSON.stringify({ etag, text }), storage),
})

export const exploreState = () => ({ data: null, busy: false, failed: false })

const shownKeys = (v, at) => [localDay(at), ...[v.ad, null, ...v.news, null, ...v.products].map(x => x?.key ?? '')].join(' ')

export function createExplore({ st, api, cache = exploreCache(), platform, samples = false, now = () => Date.now(), log = s => console.warn('[ASN]', s) }) {
  let kept = null
  let loaded = false
  let at = -Infinity
  let askedAt = -Infinity
  let shown = ''
  let running = null

  const read = got => readExplore(got.text, { now: now(), platform, samples })
  const show = got => {
    const v = read(got)
    if (!v.ok) { log(`探索的內容不能用：${v.why}`); return false }
    if (v.dropped.length) log(`探索有 ${v.dropped.length} 筆不能用，其餘照顯示：${v.dropped.slice(0, 5).join('；')}`)
    kept = got
    st.data = v
    shown = shownKeys(v, now())
    return true
  }
  const first = () => {
    if (loaded) return
    loaded = true
    const got = cache.load()
    if (got) show(got)
  }

  async function refresh() {
    st.busy = true
    askedAt = now()
    try {
      const got = await api.fetch(kept?.etag || null)
      if (got?.same === true && kept) show(kept)
      else {
        if (typeof got?.text !== 'string' || textBytes(got.text) > EXPLORE_MAX_BYTES) throw new Error('回來的不是內容檔')
        if (!show({ etag: typeof got.etag === 'string' ? got.etag : '', text: got.text })) throw new Error('內容檔的格式不對')
        cache.save(kept)
      }
      at = now()
      st.failed = false
    } catch (e) {
      log(`拿不到探索的內容：${String(e?.message ?? e)}`)
      if (kept) show(kept)
      st.failed = true
    } finally { st.busy = false; running = null }
  }

  const stay = () => {
    if (running || askedAt === -Infinity) return
    if (now() - askedAt >= EXPLORE_STAY_MS) { running = refresh(); return }
    if (!kept) return
    const v = read(kept)
    if (!v.ok || shownKeys(v, now()) === shown) return
    st.data = v
    shown = shownKeys(v, now())
  }

  return {
    st,
    stay,
    open({ force = false } = {}) {
      first()
      if (running) return running
      if (!force && now() - at < EXPLORE_GAP_MS) { if (kept) show(kept); return Promise.resolve() }
      running = refresh()
      return running
    },
  }
}

export function createExploreImages({ load, srcs, log = s => console.warn('[ASN]', s) }) {
  const asked = new Set(), lost = new Set()
  return {
    srcOf(path) {
      if (!path) return ''
      if (!asked.has(path)) {
        asked.add(path)
        Promise.resolve().then(() => load(path)).then(src => { srcs[path] = typeof src === 'string' ? src : '' }, e => { lost.add(path); log(`探索的圖讀不到 ${path}：${String(e?.message ?? e)}`) })
      }
      return srcs[path] ?? ''
    },
    broken(path) { srcs[path] = ''; lost.add(path) },
    again() { for (const path of lost) asked.delete(path); lost.clear() },
  }
}
