import { TIMED_OUT } from '../notice/plain-errors.mjs'
import { cleanDrafts, textKey } from './draft-store.mjs'

export const DRAFTS_WAIT_MS = 1000
export const DRAFTS_LOAD_MS = 2000
export const DRAFTS_MAX_CHARS = 1_000_000

function newestThatFit(texts, max = DRAFTS_MAX_CHARS) {
  let left = max
  return Object.fromEntries(Object.entries(texts).reverse().filter(([, text]) => (left -= text.length) >= 0).reverse())
}

export async function createAppDrafts({ store, onHide, timers = globalThis, log = console.warn }) {
  const failed = (what, e) => log('[ASN]', `打到一半的字${what}：${String(e?.message ?? e)}`)
  const unread = e => failed('讀不回來', e)
  let saved = null, waiting = null, timer = null, reading = true, fill = null
  const typed = new Set()
  const later = () => { timer ??= timers.setTimeout(flush, DRAFTS_WAIT_MS) }
  async function flush() {
    timer = null
    if (!waiting || reading) return
    const texts = newestThatFit(waiting)
    waiting = null
    try { await store.save({ texts }) } catch (e) { failed('存不進去', e) }
  }
  async function read() {
    try { saved = await store.load() } catch (e) { unread(e) }
    reading = false
  }
  function catchUp() {
    const untouched = Object.fromEntries(Object.entries(cleanDrafts(saved?.texts)).filter(([key]) => !typed.has(textKey(key))))
    fill?.(untouched)
    if (!waiting) return
    waiting = { ...untouched, ...waiting }
    later()
  }
  const done = read()
  let giveUp = null
  await Promise.race([done, new Promise(ok => { giveUp = timers.setTimeout(ok, DRAFTS_LOAD_MS) })])
  timers.clearTimeout(giveUp)
  if (reading) {
    unread(TIMED_OUT)
    void done.then(catchUp)
  }
  onHide(flush)
  return {
    load: () => cleanDrafts(saved?.texts),
    onLate: fn => { fill = fn },
    save(texts) {
      if (reading) for (const key of Object.keys(texts)) typed.add(textKey(key))
      waiting = texts
      later()
    },
  }
}
