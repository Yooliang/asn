import { renderMarkdown } from './markdown.mjs'
import { oneLine, plain } from './text.mjs'

export const PLAIN_LINE_SOURCE = 600

const BREAKS = /<(?:br|hr|\/?(?:p|h[1-6]|ul|ol|li|pre|blockquote|table|thead|tbody|tr|th|td|div))\b[^>]*>/g
const ENTITY = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' }

const odd = (text, mark) => (text.split(mark).length - 1) % 2 === 1
const closed = text => {
  let s = text.trimEnd().replace(/…$/, '').trimEnd().replace(/\[([^\][]*)\]\([^()\s]*$/, '$1')
  if (odd(s, '```')) s += '\n```'
  else if (odd(s.replaceAll('```', ''), '`')) s += '`'
  return odd(s, '**') ? `${s.replace(/\*+$/, '')}**` : s
}

export function plainLine(text, max = Infinity) {
  const raw = String(text ?? '')
  const more = /…\s*$/.test(raw)
  const cut = more || raw.length > PLAIN_LINE_SOURCE
  const html = renderMarkdown(cut ? closed(raw.slice(0, PLAIN_LINE_SOURCE)) : raw)
  const said = oneLine(html.replace(BREAKS, ' ').replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|quot|#39|amp);/g, e => ENTITY[e]))
  const chars = [...(said ? said + (more ? '…' : '') : oneLine(plain(raw)))]
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('')
}
