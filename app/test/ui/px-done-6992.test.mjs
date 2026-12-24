import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SPEC = fs.readFileSync(path.join(root, 'docs/畫面規範.md'), 'utf8')
const FILES = ['ask-box', 'update-panel', 'relogin-drawer', 'choice-card', 'voice-screen', 'account-card', 'launch-stage', 'sheet-drawer'].map(f => `parts/${f}.css`)
const SHEETS = FILES.map(file => ({ file, css: fs.readFileSync(path.join(root, 'app/ui', file), 'utf8') }))
const PX = { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px', '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' }
const MATH = /\b(?:calc|clamp|env|min|max|var)\([^()]*\)/gi

const exemptions = spec => {
  const table = spec.split(/^### 五之二、/m)[1]?.split(/^##+ /m)[0].split('**字級的例外')[1]?.split(/^\*\*/m)[0] ?? ''
  return table.split('\n').filter(l => /^\| /.test(l)).slice(1).flatMap(l => [...l.split('|')[3].matchAll(/`([^`]+)` ([\d.]+)(?:／([\d.]+))?/g)])
    .flatMap(([, selector, ...px]) => px.filter(Boolean).map(v => ({ selector, px: Number(v) })))
}

const declarations = css => [...maskCommentsAndStrings(css).matchAll(/([^{}]*)\{([^{}]*)\}/g)].flatMap(([, head, body]) => {
  const selectors = head.split(',').map(s => s.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim())
  return body.split(';').map(d => /^\s*(font|font-size|(?:scroll-)?(?:padding|margin)(?:-[a-z]+)*|(?:row-|column-|grid-)?gap)\s*:([\s\S]+)$/i.exec(d)).filter(Boolean).map(m => ({ prop: m[1].toLowerCase(), value: m[2].trim(), selectors }))
})

const plain = value => { let now = value, before; do { before = now; now = now.replace(MATH, '') } while (now !== before); return now }
const exempt = (list, selectors, px) => list.some(e => e.px === px && selectors.some(s => s === e.selector || s.endsWith(` ${e.selector}`)))

function leftovers(spec, css) {
  const list = exemptions(spec)
  return declarations(css).flatMap(({ prop, value, selectors }) => {
    const all = [...plain(value).matchAll(/(?<![\w.])(-?\d*\.?\d+)px/gi)].map(m => Number(m[1]))
    const bad = prop.startsWith('font') ? all.slice(0, 1).filter(px => !exempt(list, selectors, px)) : all.filter(px => px > 3 && px < 26)
    return bad.map(px => `${selectors.join(',')}{${prop}} ${px}px`)
  })
}

test('#6992 8 個小樣式檔除了畫面規範五之二例外表上的值，字級與間距不准再寫死 px', () => {
  assert.ok(exemptions(SPEC).length >= 25, '規範的字級例外表讀不出來')
  for (const { file, css } of SHEETS) {
    assert.ok(declarations(css).length >= 2, `${file} 掃不到宣告`)
    assert.deepEqual(leftovers(SPEC, css), [], `${file} 要用 var(--fs-*)／var(--sp-*)，對照畫面規範五之二`)
  }
})

test('#6992 8 個檔裡任何一處字級或間距變數換回 px 都會紅', () => {
  for (const { file, css } of SHEETS) {
    const inMath = [...css.matchAll(/\b(?:calc|clamp)\([^;}]*/gi)].map(m => [m.index, m.index + m[0].length])
    const hits = [...css.matchAll(/var\((--(?:fs|sp)-[1-5])\)/g)].filter(h => !inMath.some(([a, b]) => h.index > a && h.index < b))
    assert.ok(hits.length >= 4, `${file} 的變數用處太少：${hits.length}`)
    for (const h of hits) {
      const back = css.slice(0, h.index) + PX[h[1]] + css.slice(h.index + h[0].length)
      assert.equal(leftovers(SPEC, back).length, 1, `${file} 第 ${css.slice(0, h.index).split('\n').length} 行的 ${h[0]} 換回 ${PX[h[1]]} 沒有紅`)
    }
  }
})

test('#6992 守門認得例外表、微調值與跟畫面一起算的值，不誤抓', () => {
  for (const css of ['.a{font-size:13px}', '.a{font:600 13px/1.2 serif}', '.a{gap:6px}', '@media (max-width:700px){.a{margin:10px 0}}', '.a{padding:calc(6px + 1vw) 10px}', '.who-badge{font-size:11px}', '.xwho-badge{font-size:10px}']) assert.equal(leftovers(SPEC, css).length, 1, css)
  for (const css of ['.msg .who-badge{font-size:10px}', '.a{font:600 var(--fs-2)/1.2 serif}', '.a{font-size:var(--fs-2,12px)}', '.a{padding:2px 0 32px;margin:-15px 0;border:5px solid;width:12px}', '.a{padding-left:clamp(var(--sp-2),calc((100vw - 600px) / 3),32px)}', '.a{font-size:.92em}']) assert.deepEqual(leftovers(SPEC, css), [], css)
  assert.equal(leftovers(SPEC.replace('`.who-badge` 10', '`.who-badge` 12'), '.who-badge{font-size:10px}').length, 1, '從例外表拿掉就要紅')
})
