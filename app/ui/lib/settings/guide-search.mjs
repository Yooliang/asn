import { GUIDE_GROUPS, guideByKey } from './guides.mjs'

export const GUIDE_SEARCH_TEXT = Object.freeze({
  label: '搜尋使用指引',
  hint: '搜尋使用指引...',
  none: '找不到符合的說明。換個短一點的說法再試，或清掉搜尋看全部。',
})

const LEAD = 12
const FILLER = /怎麼樣|怎麼|怎樣|如何|為什麼|什麼是|請問|可不可以|可以|嗎|呢|\?/g

export const foldText = text => String(text ?? '').replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replaceAll('　', ' ').toLowerCase()
const termsOf = text => [...new Set(text.split(/\s+/).filter(Boolean))]

export function markParts(text, terms) {
  const folded = foldText(text)
  if (folded.length !== text.length) return [{ t: text, hit: false }]
  const on = Array(text.length).fill(false)
  for (const term of terms) for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + 1)) on.fill(true, at, at + term.length)
  const parts = []
  for (let i = 0; i < text.length; i++) {
    const last = parts.at(-1)
    if (last?.hit === on[i]) last.t += text[i]; else parts.push({ t: text[i], hit: on[i] })
  }
  return parts
}

function excerpt(text, terms) {
  const at = Math.min(...terms.map(t => foldText(text).indexOf(t)).filter(i => i >= 0))
  return at > LEAD ? `…${text.slice(at - LEAD)}` : text
}

function hitOf(item, terms) {
  const { words, blocks } = guideByKey(item.key)
  const top = foldText(`${item.title} ${item.sub}`), more = foldText(words), body = blocks.map(b => foldText(b.t))
  if (!terms.every(t => top.includes(t) || more.includes(t) || body.some(b => b.includes(t)))) return null
  const inTitle = terms.every(t => foldText(item.title).includes(t))
  const rank = inTitle ? 0 : terms.every(t => top.includes(t) || more.includes(t)) ? 1 : 2
  const missing = terms.filter(t => !top.includes(t))
  const count = b => missing.filter(t => b.includes(t)).length
  const best = missing.length ? body.reduce((a, b, i) => (count(b) > count(body[a] ?? '') ? i : a), -1) : -1
  return { ...item, rank, titleParts: markParts(item.title, terms), subParts: markParts(best < 0 ? item.sub : excerpt(blocks[best].t, terms), terms) }
}

const find = (items, terms) => (terms.length ? items.map(g => hitOf(g, terms)).filter(Boolean).sort((a, b) => a.rank - b.rank) : [])

export function searchGuides(items, query) {
  const text = foldText(query)
  const hits = find(items, termsOf(text))
  return hits.length ? hits : find(items, termsOf(text.replace(FILLER, ' ')))
}

export const groupGuides = items => GUIDE_GROUPS.map(({ key, title }) => ({ key, title, items: items.filter(g => g.group === key) })).filter(g => g.items.length)
