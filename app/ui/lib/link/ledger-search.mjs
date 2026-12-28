import { normalizeSearchQuery } from '../chat/search.mjs'

export const LEDGER_SEARCH_LIMITS = Object.freeze({ limit: 50, per_room: 20, before: 12, after: 48 })

const WHOLE = '.[\\p{M}\\u{FF9E}\\u{FF9F}\\u{1160}-\\u{11FF}\\u{1F3FB}-\\u{1F3FF}\\u{E0020}-\\u{E007F}]*'
const PIECE = new RegExp(`\\s+|[\\u{1F1E6}-\\u{1F1FF}]{2}|${WHOLE}(?:\\u{200D}${WHOLE})*`, 'gsu')

const bad = () => ({ error: 'bad_request' })
const isCount = v => Number.isSafeInteger(v) && v >= 0
const piecesOf = text => text.match(PIECE) ?? []
const spoken = pieces => pieces.map(p => (/^\s/.test(p) ? ' ' : p)).join('')

export function ledgerMatch({ text, query }) {
  if (typeof text !== 'string' || typeof query !== 'string') return bad()
  const needle = piecesOf(query).map(normalizeSearchQuery).join('')
  const pieces = needle ? piecesOf(text) : []
  let even = ''
  const ends = pieces.map(p => (even += normalizeSearchQuery(p)).length)
  const from = needle ? even.indexOf(needle) : -1
  if (from < 0) return { ok: true, found: null }
  const first = ends.findIndex(end => end > from), last = ends.findIndex(end => end >= from + needle.length)
  const low = Math.max(0, first - LEDGER_SEARCH_LIMITS.before), high = Math.min(pieces.length, last + 1 + LEDGER_SEARCH_LIMITS.after)
  return {
    ok: true,
    found: {
      before: spoken(pieces.slice(low, first)).trimStart(), hit: spoken(pieces.slice(first, last + 1)), after: spoken(pieces.slice(last + 1, high)).trimEnd(),
      cut_before: low > 0, cut_after: high < pieces.length,
    },
  }
}

export function ledgerTop({ hits, limit }) {
  if (!Array.isArray(hits) || !isCount(limit) || !hits.every(h => typeof h?.room === 'string' && h.room !== '' && isCount(h.seq) && isCount(h.at_ms))) return bad()
  const taken = new Map()
  const top = [...hits].sort((a, b) => b.at_ms - a.at_ms || (a.room < b.room ? -1 : a.room > b.room ? 1 : b.seq - a.seq)).filter(h => {
    const n = taken.get(h.room) ?? 0
    if (n >= LEDGER_SEARCH_LIMITS.per_room) return false
    taken.set(h.room, n + 1)
    return true
  }).slice(0, limit)
  return { ok: true, more: top.length < hits.length, hits: top }
}
