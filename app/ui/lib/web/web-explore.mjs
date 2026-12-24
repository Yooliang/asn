import { EXPLORE_MAX_BYTES, textBytes } from '../explore/explore-content.mjs'

export const EXPLORE_SITE = 'https://relay.myasn.app'
export const EXPLORE_URL = `${EXPLORE_SITE}/explore/content.json`
const IMAGE = /^\/explore\/img\/[a-z0-9_-]{1,61}\.(webp|png)$/
const TIMEOUT_MS = 10_000

export async function fetchExplore({ fetchFn = (...a) => globalThis.fetch(...a) }, { etag = null } = {}) {
  const res = await fetchFn(EXPLORE_URL, {
    cache: 'no-cache', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: etag ? { 'if-none-match': etag } : {}, signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (res.status === 304) return { same: true, etag: '', text: '' }
  if (res.status !== 200) throw new Error(`狀態碼 ${res.status}`)
  const text = await res.text()
  if (textBytes(text) > EXPLORE_MAX_BYTES) throw new Error('內容太大')
  return { same: false, etag: res.headers.get('etag') ?? '', text }
}

export function exploreImageUrl(path) {
  if (typeof path !== 'string' || !IMAGE.test(path)) throw new Error('圖檔的路徑不對')
  return `${EXPLORE_SITE}${path}`
}
