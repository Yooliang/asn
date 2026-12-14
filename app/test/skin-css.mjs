import fs from 'node:fs'
const rd = f => fs.readFileSync(new URL(`../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
export function splitTop(s) {
  const out = []; let d = 0, cur = '', q = ''
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = ''; continue }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue }
    if (ch === '(' || ch === '[') d++
    else if (ch === ')' || ch === ']') d--
    if (ch === ',' && d === 0) { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur); return out.map(x => x.trim()).filter(Boolean)
}
export function commonFor(skin) {
  const css = rd('themes/shared/skin-common.css'); const prefix = `:root[data-skin="${skin}"] `
  let out = '', i = 0
  while (i < css.length) {
    if (css.startsWith('/*', i)) { const j = css.indexOf('*/', i) + 2; out += css.slice(i, j) + '\n'; i = j; continue }
    if (/\s/.test(css[i])) { i++; continue }
    const k = css.indexOf('{', i), e = css.indexOf('}', k)
    const sels = splitTop(css.slice(i, k)).filter(s => s.startsWith(prefix))
    if (sels.length) out += sels.join(',') + css.slice(k, e + 1) + '\n'
    i = e + 1
  }
  return out
}
export const skinCss = (skin, own = skin === 'line' ? 'themes/line/line.css' : 'themes/modern/modern.css') => commonFor(skin) + rd(own)
