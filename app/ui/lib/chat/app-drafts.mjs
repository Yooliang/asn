import { cleanDrafts } from './draft-store.mjs'

export const DRAFTS_WAIT_MS = 1000
export const DRAFTS_MAX_CHARS = 1_000_000

function newestThatFit(texts, max = DRAFTS_MAX_CHARS) {
  let left = max
  return Object.fromEntries(Object.entries(texts).reverse().filter(([, text]) => (left -= text.length) >= 0).reverse())
}

export async function createAppDrafts({ store, onHide, timers = globalThis, log = console.warn }) {
  const failed = (what, e) => log('[ASN]', `打到一半的字${what}：${String(e?.message ?? e)}`)
  let saved = null, waiting = null, timer = null
  try { saved = await store.load() } catch (e) { failed('讀不回來', e) }
  async function flush() {
    timer = null
    if (!waiting) return
    const texts = newestThatFit(waiting)
    waiting = null
    try { await store.save({ texts }) } catch (e) { failed('存不進去', e) }
  }
  onHide(flush)
  return {
    load: () => cleanDrafts(saved?.texts),
    save(texts) {
      waiting = texts
      timer ??= timers.setTimeout(flush, DRAFTS_WAIT_MS)
    },
  }
}
