import { ASK_WORDS, GUIDE_GROUPS, guideByKey } from './guides.mjs'

const LEAD = 12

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

const HAN = /^[\u3400-\u9fff]{3,}$/u
const cutsOf = term => {
  const min = term.length > 3 ? 2 : 1
  const at = [...Array(term.length - 1).keys()].map(i => i + 1).filter(i => i >= min && term.length - i >= min)
  return at.sort((a, b) => Math.abs(term.length / 2 - a) - Math.abs(term.length / 2 - b)).map(i => [term.slice(0, i), term.slice(i)])
}

function findCut(items, terms) {
  for (let i = 0; i < terms.length; i++) {
    if (!HAN.test(terms[i])) continue
    for (const cut of cutsOf(terms[i])) {
      const hits = find(items, [...terms.slice(0, i), ...cut, ...terms.slice(i + 1)])
      if (hits.length) return hits
    }
  }
  return []
}

export function searchGuides(items, query) {
  const text = foldText(query)
  const plain = termsOf(text), bare = termsOf(text.replace(ASK_WORDS, ' '))
  for (const terms of [plain, bare]) {
    const hits = find(items, terms)
    if (hits.length) return hits
  }
  return findCut(items, plain).length ? findCut(items, plain) : findCut(items, bare)
}

export const groupGuides = items => GUIDE_GROUPS.map(({ key, title }) => ({ key, title, items: items.filter(g => g.group === key) })).filter(g => g.items.length)
