import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CSS = fs.readFileSync(path.join(root, 'ui/themes/line/line.css'), 'utf8')

const FONT_PX_KEEP = [
  { selector: ':root[data-skin="line"] .ad-new', px: 10 },
  { selector: ':root[data-skin="line"] .buddy .dp.xs>span', px: 18 },
  { selector: ':root[data-skin="line"] .room-btn .dp.xs>span', px: 18 },
]
const FONT_OK = /^(?:var\(--fs-[1-4]\)|inherit|0)$/
const SPACING_PROP = /^-?(?:scroll-)?(?:padding|margin)(?:-[a-z]+)*$|^(?:row-|column-|grid-|grid-row-|grid-column-)?gap$/

const selectorsOf = text => {
  const out = []
  let depth = 0
  let cur = ''
  for (const c of text) {
    if (c === '(' || c === '[') depth++
    if (c === ')' || c === ']') depth--
    if (c === ',' && depth === 0) { out.push(cur); cur = '' } else cur += c
  }
  return [...out, cur].map(s => s.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim())
}

function declarations(css) {
  const masked = maskCommentsAndStrings(css)
  const out = []
  for (const m of masked.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = selectorsOf(css.slice(m.index, m.index + m[1].length).replace(/\/\*[\s\S]*?\*\//g, ''))
    for (const part of m[2].split(';')) {
      const d = /^\s*([-a-zA-Z]+)\s*:([\s\S]*)$/.exec(part)
      if (d) out.push({ selectors, prop: d[1].toLowerCase(), value: d[2].trim() })
    }
  }
  return out
}

const pxOf = value => [...value.matchAll(/(?<![\w.-])(-?)(\d*\.?\d+)px/gi)].map(m => ({ negative: m[1] === '-', px: Number(m[2]) }))

function problems(css) {
  const out = []
  for (const d of declarations(css)) {
    const where = `${d.selectors.join(',')} ${d.prop}:${d.value}`
    if (d.prop === 'font-size') {
      if (FONT_OK.test(d.value)) continue
      const keep = pxOf(d.value).length === 1 && d.selectors.every(s => FONT_PX_KEEP.some(k => k.selector === s && k.px === pxOf(d.value)[0].px))
      if (!keep) out.push(`字級寫死：${where}`)
    } else if (d.prop === 'font') {
      const first = pxOf(d.value)[0]
      if (first && !d.selectors.every(s => FONT_PX_KEEP.some(k => k.selector === s && k.px === first.px))) out.push(`字級寫死：${where}`)
    } else if (SPACING_PROP.test(d.prop)) {
      if (/\b(?:calc|clamp|env|min|max)\(/i.test(d.value)) continue
      for (const { negative, px } of pxOf(d.value)) if (!negative && px > 3 && px < 26) out.push(`間距寫死 ${px}px：${where}`)
    }
  }
  return out
}

const tokenUses = (css, prefix) => declarations(css).reduce((n, d) => n + [...d.value.matchAll(new RegExp(`var\\(--${prefix}-[1-5]\\)`, 'g'))].length, 0)

test('#6990 line.css 寫死的字級只剩畫面規範五之二例外表上的兩處，間距只剩 0～3px、負外距、26px 以上與 calc／env 裡的值', () => {
  assert.ok(declarations(CSS).length > 300, `line.css 宣告讀不出來：${declarations(CSS).length}`)
  assert.deepEqual(problems(CSS), [])
})

test('#6990 line.css 字級變數恰 24 處、間距變數恰 67 處，換回寫死 px 就紅', () => {
  assert.equal(tokenUses(CSS, 'fs'), 24)
  assert.equal(tokenUses(CSS, 'sp'), 67)
  const fontPx = declarations(CSS).filter(d => d.prop === 'font-size' || d.prop === 'font').filter(d => pxOf(d.value).length).map(d => `${d.selectors[0]} ${d.value}`)
  assert.deepEqual(fontPx, [':root[data-skin="line"] .ad-new 600 10px/16px var(--font-ui)', ':root[data-skin="line"] .buddy .dp.xs>span 18px'])
})

test('#6990 守門抓得到換回寫死、表外新值，不誤抓例外與合法寫法', () => {
  const once = (from, to) => {
    assert.ok(CSS.includes(from), from)
    return CSS.replace(from, to)
  }
  assert.equal(problems(once('font-size:var(--fs-2)', 'font-size:12.5px')).length, 1)
  assert.equal(problems(once('font-size:var(--fs-4)', 'font-size:17px')).length, 1)
  assert.equal(problems(once('gap:var(--sp-2)', 'gap:6px')).length, 1)
  assert.equal(problems(once('padding:var(--sp-1);border-width:3px', 'padding:5px;border-width:3px')).length, 1)
  assert.equal(problems(once('font:600 10px/16px var(--font-ui)', 'font:600 11px/16px var(--font-ui)')).length, 1)
  assert.equal(problems(once('.buddy .dp.xs>span,', '.buddy .dp.s>span,')).length, 1)
  assert.equal(problems(CSS + '\n:root[data-skin="line"] .x{padding:0 17px}').length, 1)
  assert.equal(problems(CSS + '\n:root[data-skin="line"] .x{font-size:13px}').length, 1)
  assert.equal(problems(CSS + '\n:root[data-skin="line"] .x{scroll-margin-top:9px}').length, 1)
  assert.notEqual(tokenUses(once('padding:var(--sp-2) var(--sp-3)', 'padding:2px var(--sp-3)'), 'sp'), 67)
  assert.deepEqual(problems(CSS + '\n:root[data-skin="line"] .x{padding:3px 42px;margin:-15px 0 0;gap:calc(8px + 1vw);border:5px solid;width:19px;font-size:inherit}'), [])
  assert.deepEqual(problems('/* .a{font-size:13px} */ .b{content:"padding:9px"}'), [])
})
