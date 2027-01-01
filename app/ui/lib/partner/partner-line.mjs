export const LINE_FADE_MS = 3600_000
export const LINE_HIDE_MS = 24 * 3600_000
export const LINE_ICON = Object.freeze({ status: 'rename', words: 'msg' })

export const statusOfRow = row => {
  const text = typeof row?.status_text === 'string' ? row.status_text.replace(/\s+/g, ' ').trim() : ''
  const at = text ? Date.parse(row.status_at) : NaN
  return Number.isFinite(at) ? { statusText: text, statusAt: at } : { statusText: '', statusAt: 0 }
}

export function partnerLine(friend, words, now) {
  const statusAt = friend?.statusText && friend.status !== 'offline' ? friend.statusAt : 0
  const wordsAt = words?.text ? words.at : 0
  const status = statusAt > 0 && statusAt > wordsAt
  const text = status ? friend.statusText : words?.text
  if (!text) return null
  const age = now - (status ? statusAt : wordsAt)
  if (age > LINE_HIDE_MS) return null
  return { icon: status ? LINE_ICON.status : LINE_ICON.words, text, faded: age > LINE_FADE_MS }
}
