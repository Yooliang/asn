export const COUNT_GAP_MS = 60_000
export const COUNT_WAIT_MS = 20_000
export const COUNT_MAX_ITEMS = 100
export const COUNT_MAX_EACH = 5

export function createExploreCounter({ send, skip = () => false, now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id), log = s => console.warn('[ASN]', s) }) {
  let seen = new Set()
  const pending = new Map()
  let timer = null
  let sentAt = -Infinity
  let warned = false

  const add = (key, field) => {
    if (typeof key !== 'string' || !key || skip(key)) return
    const got = pending.get(key) ?? { key, shows: 0, clicks: 0 }
    if (got[field] >= COUNT_MAX_EACH) return
    pending.set(key, { ...got, [field]: got[field] + 1 })
    arm(COUNT_WAIT_MS)
  }
  const arm = wait => {
    if (timer !== null || !pending.size) return
    timer = later(flush, Math.max(wait, sentAt + COUNT_GAP_MS - now()))
  }
  function flush() {
    timer = null
    if (!pending.size) return
    const items = [...pending.values()].slice(0, COUNT_MAX_ITEMS)
    for (const x of items) pending.delete(x.key)
    sentAt = now()
    Promise.resolve().then(() => send(items)).then(() => { warned = false }, e => {
      if (!warned) log(`探索的次數沒送出，這批不補：${String(e?.message ?? e)}`)
      warned = true
    })
    arm(COUNT_WAIT_MS)
  }

  return {
    opened() { seen = new Set() },
    shown(key) { if (seen.has(key)) return; seen.add(key); add(key, 'shows') },
    clicked: key => add(key, 'clicks'),
    left() {
      if (!pending.size) return
      if (timer !== null) cancel(timer)
      timer = null
      if (now() - sentAt >= COUNT_GAP_MS) flush()
      else arm(0)
    },
  }
}
