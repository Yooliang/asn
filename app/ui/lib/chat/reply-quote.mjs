import { LABEL_HIDDEN_MARKS, PARTNER_NAME_MAX } from '../partner/partner-name.mjs'
import { FILE_LABEL, PHOTO_LABEL, photoLines } from '../photo/photo.mjs'

export const QUOTE_PREFIX = '↩ 回覆 '
export const EXCERPT_MAX = 40
const QUOTE_RE = new RegExp(`^↩ 回覆 ([^：\\n]{1,${PARTNER_NAME_MAX}})：([^\\n]*)(?:\\n|$)`)

// 拆出第一行的引用：{ quote: { author, excerpt } | null, body }
export function splitQuote(text) {
  const t = String(text ?? '')
  const m = QUOTE_RE.exec(t)
  if (!m) return { quote: null, body: t }
  return { quote: { author: m[1].trim(), excerpt: m[2].trim() }, body: t.slice(m[0].length) }
}

const LABEL_LINES = new RegExp(`^(?:(?:${PHOTO_LABEL}|${FILE_LABEL})[^\\n]*\\n)*`)
export function withoutQuote(text) {
  const t = String(text ?? ''), labels = LABEL_LINES.exec(t)[0]
  const { quote, body } = splitQuote(t.slice(labels.length))
  return (quote ? body.trim() || labels.trim() : t.trim()) || t
}

export function excerptOf(text, n = EXCERPT_MAX) {
  const body = splitQuote(text).body
  const t = body.replace(/\s+/g, ' ').trim()
  const chars = [...t]
  if (chars.length <= n || (chars.length === n + 1 && t.endsWith('…'))) return t
  return `${chars.slice(0, n).join('')}…`
}

export const quotable = m => (splitQuote(m?.text).body.trim() ? m.text : photoLines(m?.photos))

const cleanAuthor = a => [...String(a ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}：「」『』[\]【】]/gu, '').replace(LABEL_HIDDEN_MARKS, '')].slice(0, PARTNER_NAME_MAX).join('').trim()
export const quoteLine = (author, text) => `${QUOTE_PREFIX}${cleanAuthor(author) || '對方'}：${excerptOf(text)}`

export function replyTarget(m, { friend, meName, index } = {}) {
  if (!m || m.k === 'sys') return null
  const excerpt = excerptOf(quotable(m))
  if (!excerpt) return null
  const mine = m.k === 'me'
  const author = mine ? String(meName || '我') : String(m.who || friend?.nick || '對方')
  const can = friend?.room === true && !mine && (friend.mentionable ?? []).some(t => t.label === author)
  return { author, excerpt, seq: Number.isInteger(m.seq) ? m.seq : undefined, index, mention: can ? author : '' }
}

// 組出要送的內文：引用行＋（自動 @ 對方）＋使用者打的字；沒打字回空字串
export function composeReply(target, draft) {
  let d = String(draft ?? '').trim()
  if (!d) return ''
  if (!target) return d
  if (target.mention && !d.includes(`@${target.mention}`)) d = `@${target.mention} ${d}`
  return `${QUOTE_PREFIX}${cleanAuthor(target.author) || '對方'}：${target.excerpt}\n${d}`
}

// 點引用找回原訊息，回記錄裡的位置（-1＝找不到，可能在更早、還沒載入的紀錄）。
// 有序號（群組）用序號；否則在這則之前找作者相符、內文以摘要開頭的最近一則
export function findQuoted(log, index, quote, { meName } = {}) {
  if (!quote || !Array.isArray(log)) return -1
  if (Number.isInteger(quote.seq)) {
    const i = log.findIndex(m => m?.seq === quote.seq)
    if (i >= 0) return i
  }
  const ex = String(quote.excerpt ?? '').replace(/…$/, '').trim()
  if (!ex) return -1
  const author = cleanAuthor(quote.author)
  const byMe = meName != null && author === cleanAuthor(meName)
  for (let i = Math.min(index, log.length) - 1; i >= 0; i--) {
    const m = log[i]
    if (!m || m.k === 'sys') continue
    if (byMe ? m.k !== 'me' : m.k !== 'them' || (m.who && cleanAuthor(m.who) !== author)) continue
    if (excerptOf(quotable(m), 1e9).startsWith(ex)) return i
  }
  return -1
}
