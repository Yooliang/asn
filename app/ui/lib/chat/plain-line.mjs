import { renderMarkdown } from './markdown.mjs'

const CACHE_MAX = 400
const BLOCK = new Set(['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'th', 'td', 'pre', 'blockquote', 'div', 'table', 'thead', 'tbody'])
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
const unesc = s => s.replace(/&(?:amp|lt|gt|quot|#39);/g, m => ENT[m])
const EMO_SPAN = /<span class="emo" title="([^"]*)">[^<]*<\/span>/g
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s+[a-zA-Z-]+="[^"]*")*\s*\/?>/g
const squash = s => String(s ?? '').replace(/\s+/g, ' ').trim()

function htmlLine(html) {
  const src = html.replace(EMO_SPAN, '$1')
  const lists = []
  let out = '', last = 0
  for (const m of src.matchAll(TAG)) {
    out += src.slice(last, m.index)
    last = m.index + m[0].length
    const close = m[1] === '/', name = m[2].toLowerCase()
    if (name === 'ol' || name === 'ul') {
      if (close) lists.pop(); else lists.push(name === 'ol' ? 0 : -1)
      out += ' '
    } else if (name === 'li' && !close && lists.length && lists[lists.length - 1] >= 0) {
      out += ` ${++lists[lists.length - 1]}. `
    } else if (BLOCK.has(name)) out += ' '
  }
  return squash(unesc(out + src.slice(last)))
}

const cache = new Map()

export function plainLine(src) {
  const text = String(src ?? '')
  const hit = cache.get(text)
  if (hit !== undefined) { cache.delete(text); cache.set(text, hit); return hit }
  const line = htmlLine(renderMarkdown(text)) || squash(text)
  cache.set(text, line)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
  return line
}
