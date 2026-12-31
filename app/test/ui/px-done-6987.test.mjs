import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SPEC = fs.readFileSync(path.join(root, 'docs/畫面規範.md'), 'utf8')
const FILE = 'parts/style-chat-media.css'
const CSS = fs.readFileSync(path.join(root, 'app/ui', FILE), 'utf8')

const fontExempt = spec => {
  const section = spec.replace(/<!--[\s\S]*?-->/g, '').split(/^### 五之二、/m)[1]?.split(/^##+ /m)[0] ?? ''
  const table = section.split('**字級的例外')[1]?.split(/^\*\*/m)[0] ?? ''
  return table.split('\n').filter(l => /^\| /.test(l)).slice(1).flatMap(l => [...l.split('|')[3].matchAll(/`([^`]+)` ([\d.]+)(?:／([\d.]+))?/g)]
    .flatMap(m => [m[2], m[3]].filter(Boolean).map(px => ({ selector: m[1], px: Number(px) }))))
}

const declarations = css => {
  const out = []
  const stack = []
  let buf = ''
  const flush = () => {
    const m = /^\s*(font|font-size|(?:padding|margin)(?:-[a-z]+)*|(?:row-|column-|grid-)?gap)\s*:([\s\S]+)$/i.exec(buf)
    if (m) out.push({ prop: m[1].toLowerCase(), value: m[2].trim(), selectors: (stack.at(-1) ?? '').split(',').map(s => s.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim()) })
    buf = ''
  }
  for (const c of maskCommentsAndStrings(css)) {
    if (c === '{') { stack.push(buf); buf = '' } else if (c === '}') { flush(); stack.pop() } else if (c === ';') flush()
    else buf += c
  }
  return out
}

const stripMath = value => {
  let out = '', depth = 0
  for (let i = 0; i < value.length; i++) {
    if (!depth && /^(?:calc|clamp|env|min|max)\(/i.test(value.slice(i))) { depth = 1; i = value.indexOf('(', i); continue }
    if (depth) { if (value[i] === '(') depth++; else if (value[i] === ')') depth--; continue }
    out += value[i]
  }
  return out
}

const pxOf = value => [...value.replace(/var\([^()]*\)/g, '').matchAll(/(?<![\w.-])(-?)(\d*\.?\d+)px/gi)].map(m => ({ neg: !!m[1], px: Number(m[2]) }))

function leftovers(spec, css) {
  const exempt = fontExempt(spec)
  const out = []
  for (const d of declarations(css)) {
    const where = d.selectors.join(',')
    if (d.prop.startsWith('font')) {
      for (const { px } of d.prop === 'font' ? pxOf(d.value).slice(0, 1) : pxOf(d.value)) {
        if (!exempt.some(e => e.px === px && d.selectors.includes(e.selector))) out.push(`${where} 字級 ${px}px`)
      }
    } else {
      for (const { neg, px } of pxOf(stripMath(d.value))) if (!neg && px > 3 && px < 26) out.push(`${where} 間距 ${px}px`)
    }
  }
  return out
}

test('#6987 style-chat-media.css 除了畫面規範五之二例外表上的值，字級與間距不准再寫死 px', () => {
  assert.ok(fontExempt(SPEC).length >= 25, '規範的字級例外表讀不出來')
  assert.ok(declarations(CSS).length >= 130, '樣式檔掃不到宣告')
  assert.deepEqual(leftovers(SPEC, CSS), [], '改用 var(--fs-*)／var(--sp-*)，對照畫面規範五之二')
})

test('#6987 style-chat-media.css 裡任何一處字級或間距變數換回 px 都會紅', () => {
  const back = { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px', '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
  const masked = maskCommentsAndStrings(CSS)
  const inMath = [...masked.matchAll(/\b(?:calc|clamp|env|min|max)\(/gi)].map(m => { let i = m.index + m[0].length, depth = 1; while (depth && i < masked.length) { if (masked[i] === '(') depth++; else if (masked[i] === ')') depth--; i++ } return [m.index, i] })
  const hits = [...masked.matchAll(/var\((--(?:fs|sp)-[1-5])\)/g)].filter(h => !inMath.some(([a, b]) => h.index > a && h.index < b))
  assert.ok(hits.length >= 120, `變數用處太少：${hits.length}`)
  for (const h of hits) {
    const changed = CSS.slice(0, h.index) + back[h[1]] + CSS.slice(h.index + h[0].length)
    assert.equal(leftovers(SPEC, changed).length, 1, `第 ${CSS.slice(0, h.index).split('\n').length} 行的 ${h[0]} 換回 ${back[h[1]]} 沒有紅`)
  }
})

test('#6987 守門認得例外表、微調值與跟畫面一起算的值，不誤抓', () => {
  for (const css of ['.a{font-size:13px}', '.a{font:600 13px/1.2 sans-serif}', '.a{padding:6px 0}', '.a{gap:8px}', '@media (max-width:700px){.a{margin:10px 0}}', '.a{padding:3px var(--sp-1) 5px}', '.call-name{font-size:17px}', '.a{padding:calc(6px + 1vw) 10px}', '.xcall-name{font-size:18px}']) assert.equal(leftovers(SPEC, css).length, 1, css)
  for (const css of ['.call-name{font-size:18px}', '.a{font:600 var(--fs-2)/1.2 sans-serif}', '.a{font-size:var(--fs-2,12px)}', '.a{padding:2px 0 32px;margin:-6px 0;border:5px solid;width:12px}', '.a{padding:calc(6px + env(safe-area-inset-top,0px)) 2px}', '.a{font-size:inherit}']) assert.deepEqual(leftovers(SPEC, css), [], css)
  assert.equal(leftovers(SPEC.replace('`.call-name` 18／22', '`.call-name` 22'), '.call-name{font-size:18px}').length, 1, '從例外表拿掉就要紅')
})
