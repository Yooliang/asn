import { LABEL_HIDDEN_MARKS, PARTNER_NAME_MAX } from '../partner/partner-name.mjs'
import { FILE_LABEL, PHOTO_LABEL, photoLines } from '../photo/photo.mjs'
import { choicePlain } from '../partner/ask-choice.mjs'
import { cutText } from '../core/value.mjs'
import { flatMarkdownText, markdownPlainText } from './markdown.mjs'
import { hasMention } from './mention-match.mjs'

export const QUOTE_PREFIX = '↩ 回覆 '
export const EXCERPT_MAX = 40
const ROOM_EXCERPT_MAX = 80
const QUOTE_RE = new RegExp(`^↩ 回覆 ([^：\\n]{1,${PARTNER_NAME_MAX}})：([^\\n]*)(?:\\n|$)`)

export function splitQuote(text) {
  const t = String(text ?? '')
  const m = QUOTE_RE.exec(t)
  if (!m) return { quote: null, body: t }
  return { quote: { author: m[1].trim(), excerpt: m[2].trim() }, body: t.slice(m[0].length) }
}

const LABEL_LINES = new RegExp(`^(?:(?:${PHOTO_LABEL}|${FILE_LABEL})[^\\n]*\\n)*`)
export function withoutQuote(text) {
  const t = choicePlain(String(text ?? '')), labels = LABEL_LINES.exec(t)[0]
  const { quote, body } = splitQuote(t.slice(labels.length))
  return (quote ? body.trim() || labels.trim() : t.trim()) || t
}

const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cutLine = (t, n) => {
  const chars = [...t]
  return chars.length <= n || (chars.length === n + 1 && t.endsWith('…')) ? t : `${chars.slice(0, n).join('')}…`
}
export const excerptOf = (text, n = EXCERPT_MAX) => cutLine(oneLine(choicePlain(splitQuote(text).body)), n)

export const roomExcerpt = raw => ({ excerpt: cutText(oneLine(raw), ROOM_EXCERPT_MAX), ...([...String(raw ?? '')].length >= ROOM_EXCERPT_MAX ? { cut: true } : {}) })

export const quotable = m => (splitQuote(m?.text).body.trim() ? choicePlain(m.text) : photoLines(m?.photos))

const SHOWN = { ai: true }
const quotedSource = (quote, m) => {
  const body = splitQuote(quotable(m)).body, said = oneLine(quote.excerpt), head = said.replace(/…$/, '').trim()
  const cut = quote.cut === true || head !== said
  return [body, `${photoLines(m?.photos)}\n${body}`].find(t => oneLine(t) === said || (cut && head && oneLine(t).startsWith(head)))
}
export function quoteShown(quote, m = null) {
  const source = m ? quotedSource(quote, m) : undefined
  return source === undefined
    ? { found: false, text: flatMarkdownText(quote?.excerpt, { ...SHOWN, cut: quote?.cut === true }) }
    : { found: true, text: cutLine(markdownPlainText(source, SHOWN), Number.isInteger(quote.seq) ? ROOM_EXCERPT_MAX : EXCERPT_MAX) }
}

const cleanAuthor = a => [...String(a ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}：「」『』[\]【】]/gu, '').replace(LABEL_HIDDEN_MARKS, '')].slice(0, PARTNER_NAME_MAX).join('').trim()
export const quoteLine = (author, text) => `${QUOTE_PREFIX}${cleanAuthor(author) || '對方'}：${excerptOf(text)}`

export function replyTarget(m, { friend, meName, index } = {}) {
  if (!m || m.k === 'sys') return null
  const excerpt = excerptOf(quotable(m))
  if (!excerpt) return null
  const mine = m.k === 'me'
  const author = mine ? String(meName || '我') : String(m.who || friend?.nick || '對方')
  const target = { author, excerpt, shown: quoteShown({ excerpt }, m).text, seq: Number.isInteger(m.seq) ? m.seq : undefined, index, mention: '' }
  if (mine || friend?.room !== true) return target
  if (m.fk && friend.names) return replyNow({ ...target, fk: m.fk, ...(m.pid ? { pid: m.pid } : {}) }, friend)
  return { ...target, ...mentionOf(friend, author) }
}

function mentionOf(friend, author) {
  const names = (friend.mentionable ?? []).map(t => t.label)
  return names.includes(author) ? { mention: author, names } : { mention: '' }
}

export function memberKeyNow({ fk, pid }, { names, partners }) {
  const moved = pid && Object.keys(partners ?? {}).find(key => partners[key] === pid)
  if (moved) return moved
  return names?.[fk] && !(pid && partners?.[fk]) ? fk : ''
}

export function replyNow(target, friend) {
  if (!target?.fk || friend?.room !== true || !friend.names) return target
  const fk = memberKeyNow(target, friend), author = friend.names[fk] || target.author
  const said = fk && !target.quiet ? mentionOf(friend, author) : { mention: '' }
  return author === target.author && said.mention === target.mention ? target : { ...target, author, ...said }
}

export function composeReply(target, draft) {
  let d = String(draft ?? '').trim()
  if (!d) return ''
  if (!target) return d
  if (target.mention && !hasMention(d, target.mention, target.names ?? [])) d = `@${target.mention} ${d}`
  return `${QUOTE_PREFIX}${cleanAuthor(target.author) || '對方'}：${target.excerpt}\n${d}`
}

export function findQuoted(log, index, quote, { meName, nick } = {}) {
  if (!quote || !Array.isArray(log)) return -1
  if (Number.isInteger(quote.seq)) {
    const i = log.findIndex(m => m?.seq === quote.seq)
    if (i >= 0) return i
  }
  const ex = String(quote.excerpt ?? '').replace(/…$/, '').trim()
  if (!ex) return -1
  const author = cleanAuthor(quote.author)
  const byMe = meName != null && author === cleanAuthor(meName), byThem = !byMe && !!nick && author === cleanAuthor(nick)
  const said = []
  for (let i = Math.min(index, log.length) - 1; i >= 0; i--) {
    const m = log[i]
    if ((m?.k === 'me' || m?.k === 'them') && excerptOf(quotable(m), 1e9).startsWith(ex)) said.push(i)
  }
  const named = m => (m.k === 'me' ? byMe || (!byThem && !!m.from && cleanAuthor(m.from) === author) : !byMe && cleanAuthor(m.who || nick) === author)
  const unnamed = m => (m.k === 'me' ? !!nick && !byThem : !byMe && !m.who)
  return said.find(i => named(log[i])) ?? said.find(i => unnamed(log[i])) ?? -1
}
