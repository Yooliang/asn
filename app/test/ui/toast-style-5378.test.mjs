import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { splitTop } from '../skin-css.mjs'

const ui = new URL('../../ui/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, ui), 'utf8').replace(/\r\n/g, '\n')
const stripReduced = css => css.replace(/@media\s*\(prefers-reduced-motion:reduce\)\s*\{[^{}]*\{[^{}]*\}\s*\}/g, '')
const rules = (css, keepMedia = false) => [...(keepMedia ? css : stripReduced(css)).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .flatMap(m => splitTop(m[1]).map(selector => ({ selector: selector.replace(/\s+/g, ' ').replace(/data-skin=([a-z]+)/g, 'data-skin="$1"').trim(), decls: m[2] })))
const splitDecls = s => { const out = []; let d = 0, q = '', cur = ''; for (const ch of s) { if (q) { cur += ch; if (ch === q) q = '' } else if (ch === '"' || ch === "'") { q = ch; cur += ch } else if (ch === '(') { d++; cur += ch } else if (ch === ')') { d--; cur += ch } else if (ch === ';' && d === 0) { out.push(cur); cur = '' } else cur += ch } out.push(cur); return out }
const declMap = decls => Object.fromEntries(splitDecls(decls).filter(x => x.trim()).map(d => {
  const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]
}))
const isToastSelector = selector => /\.toast(-body)?(?![\w-])/.test(selector)
const links = () => [...read('pages/toast/toast.html').matchAll(/href="([^"]+\.css)"/g)]
  .map(m => path.posix.normalize(path.posix.join('pages/toast', m[1])))

function cascade(skin, targetSelector) {
  const matched = []
  links().forEach((file, order) => {
    for (const rule of rules(read(file))) {
      if (rule.selector === targetSelector) matched.push({ order, spec: 1, decls: rule.decls })
      else if (rule.selector === `:root[data-skin="${skin}"] ${targetSelector}`) matched.push({ order, spec: 2, decls: rule.decls })
    }
  })
  const out = {}, sides = {}
  const borderParts = v => { const m = v.match(/^(\S+)\s+(\S+)\s+(.+)$/); return m ? [m[1], m[2], m[3]] : [null, null, v] }
  for (const m of matched.sort((a, b) => a.spec - b.spec || a.order - b.order)) {
    for (const [k, v] of Object.entries(declMap(m.decls))) {
      if (k === 'border') { const [w, s, c] = borderParts(v); out['border-width'] = w; out['border-style'] = s; for (const side of ['top', 'right', 'bottom', 'left']) sides[side] = c }
      else if (k === 'border-color') for (const side of ['top', 'right', 'bottom', 'left']) sides[side] = v
      else if (/^border-(top|right|bottom|left)$/.test(k)) sides[k.slice(7)] = borderParts(v)[2]
      else if (/^border-(top|right|bottom|left)-color$/.test(k)) sides[k.split('-')[1]] = v
      else if (k === 'background') { const grad = /gradient\(/.test(v); out['background-image'] = grad ? v : 'none'; out['background-color'] = grad ? 'transparent' : v }
      else out[k] = v
    }
  }
  return { ...out, sides }
}

test('#5378 右下角小視窗三套外觀級聯後的邊框、底色、圓角與搬移前同值，內距是 --sp-1', () => {
  assert.ok(links().length >= 8, 'toast 頁樣式表清單讀得到')
  const seen = new Set()
  for (const file of links()) for (const rule of rules(read(file), true)) if (isToastSelector(rule.selector)) {
    seen.add(rule.selector)
    assert.ok(!/!important/.test(rule.decls), `${file} ${rule.selector} 不准用 !important 蓋級聯`)
  }
  assert.deepEqual([...seen].sort(), ['.toast', '.toast .titlebar', '.toast-body', '.toast-body .tx', '.toast-body b', '.toast-body small',
    ':root[data-skin="line"] .toast', ':root[data-skin="modern"] .toast'].sort(),
    'toast 選擇器只有登記的這幾支，新增變體要先進這張表')
  const aero = cascade('aero', '.toast')
  for (const side of ['top', 'right', 'bottom', 'left']) assert.equal(aero.sides[side], 'rgba(40,80,130,.7)', side)
  assert.equal(aero['background-image'], 'linear-gradient(180deg,var(--glass-top),var(--glass-bottom))')
  assert.equal(aero['background-color'], 'transparent')
  assert.equal(aero['box-shadow'], 'inset 0 0 0 1px var(--glass-edge)')
  for (const skin of ['modern', 'line']) {
    const t = cascade(skin, '.toast')
    for (const side of ['top', 'right', 'bottom', 'left']) assert.equal(t.sides[side], '#d9d6cf', `${skin} ${side}`)
    assert.equal(t['background-color'], 'var(--panel-soft)', skin)
    assert.equal(t['background-image'], 'none', skin)
    assert.equal(t['box-shadow'], 'none', skin)
  }
  for (const skin of ['aero', 'modern', 'line']) {
    const t = cascade(skin, '.toast')
    assert.equal(t['border-width'], '1px', skin); assert.equal(t['border-style'], 'solid', skin)
    assert.equal(t['border-radius'], '7px', skin); assert.equal(t.padding, '0 var(--sp-1) var(--sp-1)', skin)
    assert.equal(t.cursor, 'pointer', skin); assert.match(t.animation, /^slide-in /, skin)
    const body = cascade(skin, '.toast-body')
    assert.equal(body['background-image'], 'linear-gradient(var(--panel),var(--panel-soft))', skin)
    for (const side of ['top', 'right', 'bottom', 'left']) assert.equal(body.sides[side], 'var(--line)', `${skin} ${side}`)
    assert.equal(body['border-width'], '1px', skin); assert.equal(body['border-radius'], '3px', skin)
    assert.equal(cascade(skin, '.toast-body b').color, 'var(--link)', skin)
    assert.equal(cascade(skin, '.toast-body small').color, 'var(--muted)', skin)
  }
})

test('#5378 style-shell 的 toast 規則只留結構、不再自刻顏色', () => {
  const shell = rules(read('parts/style-shell.css'), true).filter(rule => isToastSelector(rule.selector) && !rule.selector.startsWith('html.toast-page'))
  assert.ok(shell.length >= 5, 'toast 結構規則還在 style-shell')
  const paint = /^(color|background|border|border-(top|right|bottom|left)|border-(top|right|bottom|left)-color|border-color|box-shadow|text-shadow|outline|outline-color|fill|stroke|caret-color|accent-color|filter|--)/ 
  for (const rule of shell) for (const k of Object.keys(declMap(rule.decls)))
    assert.ok(!paint.test(k) || /^border-(width|style|radius|top-left-radius|top-right-radius|bottom-left-radius|bottom-right-radius)$/.test(k),
      `${rule.selector} 不准在 style-shell 自刻 ${k}，顏色走 aero／base／skin-common`)
})
