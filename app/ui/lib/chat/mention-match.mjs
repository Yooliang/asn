const BOUNDARY = '(?![-_])(?=$|[\\s\\p{P}\\p{S}])'
const DONE = new RegExp(`^${BOUNDARY}`, 'u')
export const nameEnds = rest => DONE.test(rest)
export function mentionRe(labels, aiNames = []) {
  const names = [...new Set([...labels, ...aiNames].filter(Boolean))].sort((a, b) => b.length - a.length)
  const tail = n => (aiNames.includes(n) ? `(?:（[^（）<]{1,60}）)${labels.includes(n) ? '?' : ''}` : '')
  return names.length ? new RegExp(`[@＠](${names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + tail(n)).join('|')})${BOUNDARY}`, 'giu') : null
}

export function hasMention(text, label, labels) {
  const re = mentionRe([label, ...labels])
  return re !== null && [...String(text).matchAll(re)].some(m => m[1].toLowerCase() === label.toLowerCase())
}

export function mentionedIn(text, labels) {
  const names = (Array.isArray(labels) ? labels : []).filter(n => typeof n === 'string' && n)
  const re = mentionRe(names)
  const said = new Set(re ? [...String(text ?? '').matchAll(re)].map(m => m[1].toLowerCase()) : [])
  return names.filter(n => said.has(n.toLowerCase()))
}
