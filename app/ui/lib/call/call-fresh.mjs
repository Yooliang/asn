import { CLOCK_OFF_MS } from '../chat/unsent.mjs'

const keyOf = m => (m?.id ? `id:${m.id}` : `${m?.t}|${m?.text}`)

export function createTakeFresh(entries, startedAt) {
  const before = (entries ?? []).filter(m => m?.k === 'them' || m?.k === 'unsent')
  const seen = new Set(before.map(keyOf))
  const since = Math.max(startedAt - CLOCK_OFF_MS, ...before.filter(m => m.k === 'them' && Number.isFinite(m.t)).map(m => m.t))
  return m => {
    if (m.k === 'them' && Number.isFinite(m.t) && m.t < since) return false
    const key = keyOf(m)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}
