import { maskCommentsAndStrings } from './token-spacing-relogin-drawer-scan-2105.mjs'

const block = (spec, title) => {
  const section = spec.replace(/<!--[\s\S]*?-->/g, '').split(/^### 五之二、/m)[1]?.split(/^##+ /m)[0] ?? ''
  return section.split(`**${title}`)[1]?.split(/^\*\*/m)[0] ?? ''
}
const rows = text => text.split('\n').filter(l => /^\| /.test(l)).slice(1).map(l => l.split('|').slice(1, -1).map(c => c.trim()))

export function rules(spec) {
  const exempt = rows(block(spec, '字級的例外')).flatMap(r => [...r[2].matchAll(/`([^`]+)` ([\d.]+)(?:／([\d.]+))?/g)]
    .flatMap(m => [m[2], m[3]].filter(Boolean).map(px => ({ selector: m[1], px: Number(px) }))))
  const values = title => rows(block(spec, title)).flatMap(r => [...r[0].matchAll(/([\d.]+)px/g)].map(m => Number(m[1])))
  return { exempt, font: values('字級的合併'), spacing: values('間距的合併') }
}

const splitSelectors = text => {
  const out = []
  let depth = 0, cur = ''
  for (const c of text) {
    if (c === '(' || c === '[') depth++
    if (c === ')' || c === ']') depth--
    if (c === ',' && depth === 0) { out.push(cur); cur = '' } else cur += c
  }
  return [...out, cur].map(s => s.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim())
}

export function declarations(css) {
  const out = []
  const stack = []
  let buf = ''
  const flush = () => {
    const m = /^\s*(font|font-size|(?:padding|margin)(?:-[a-z]+)*|(?:row-|column-|grid-)?gap)\s*:([\s\S]+)$/i.exec(buf)
    if (m) out.push({ prop: m[1].toLowerCase(), value: m[2].trim(), selectors: splitSelectors(stack.at(-1) ?? '') })
    buf = ''
  }
  for (const c of maskCommentsAndStrings(css)) {
    if (c === '{') { stack.push(buf); buf = '' } else if (c === '}') { flush(); stack.pop() } else if (c === ';') flush()
    else buf += c
  }
  return out
}
export const pxOf = value => [...value.matchAll(/(?<![\w.-])-?(\d*\.?\d+)px/gi)].map(m => Number(m[1]))
export const fontPx = d => (d.prop === 'font' ? pxOf(d.value.split('/')[0]).slice(0, 1) : pxOf(d.value.replace(/var\([^()]*\)/g, '')))
export const names = (selectors, wanted) => selectors.some(s => s === wanted || (s.endsWith(wanted) && (!/^[.#:]/.test(wanted) ? /[\s>]$/.test(s.slice(0, -wanted.length)) : true)))
const noVars = value => { let v = value, prev; do { prev = v; v = v.replace(/var\([^()]*\)/gi, '') } while (v !== prev); return v }
const SIZED = /\b(?:calc|clamp|env|min|max)\(/i

export function leftovers(spec, sheets) {
  const { exempt } = rules(spec)
  const isExempt = (selectors, px) => exempt.some(e => e.px === px && names(selectors, e.selector))
  const out = []
  for (const { file, text } of sheets) for (const d of declarations(text)) {
    const where = `${file} ${d.selectors.join(',')}{${d.prop}:${d.value}}`
    if (d.prop.startsWith('font')) {
      for (const px of fontPx({ ...d, value: noVars(d.value) })) if (!isExempt(d.selectors, px)) out.push(where)
    } else if (!SIZED.test(d.value)) {
      for (const px of pxOf(noVars(d.value).replace(/(?<![\w.])-[\d.]+px/g, ''))) if (px > 3 && px < 26) out.push(where)
    }
  }
  return out
}
