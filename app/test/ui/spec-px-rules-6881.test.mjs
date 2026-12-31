import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { declarations, fontPx, names, pxOf, rules } from '../helpers/px-rules-6881.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SPEC = fs.readFileSync(path.join(root, 'docs/畫面規範.md'), 'utf8')
const UI = path.join(root, 'app/ui')
const cssFiles = fs.readdirSync(UI, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.css') && !f.startsWith('vendor/')).sort()
const CSS = cssFiles.map(file => ({ file, text: fs.readFileSync(path.join(UI, file), 'utf8') }))

function problems(spec, sheets) {
  const { exempt, font, spacing } = rules(spec)
  const seen = new Set()
  const out = []
  for (const { file, text } of sheets) for (const d of declarations(text)) {
    if (d.prop.startsWith('font')) for (const px of fontPx(d)) {
      const hits = exempt.filter(e => e.px === px && names(d.selectors, e.selector))
      for (const h of hits) seen.add(`${h.selector} ${h.px}`)
      if (!hits.length && !font.includes(px)) out.push(`${file} ${d.selectors.join(',')} 字級 ${px}px 不在例外也不在合併表`)
    }
    else if (!/\b(?:calc|clamp|env|min|max)\(/.test(d.value)) for (const px of pxOf(d.value.replace(/(?<![\w.])-[\d.]+px/g, ''))) {
      if (px > 3 && px < 26 && ![4, 8, 12, 16, 24].includes(px) && !spacing.includes(px)) out.push(`${file} ${d.selectors.join(',')} 間距 ${px}px 不在合併表`)
    }
  }
  for (const e of exempt) if (!seen.has(`${e.selector} ${e.px}`)) out.push(`例外 ${e.selector} ${e.px} 在畫面樣式裡已經沒有，要從規範拿掉`)
  return out
}

test('#6881 畫面樣式裡每一種寫死的字級與間距，都在畫面規範五之二的例外或合併表裡，例外也都還在', () => {
  const r = rules(SPEC)
  assert.ok(r.exempt.length >= 25 && r.font.length === 13 && r.spacing.length === 11, `表格讀不出來：例外 ${r.exempt.length}、字級 ${r.font.length}、間距 ${r.spacing.length}`)
  assert.ok(CSS.length >= 20, '樣式檔掃不到')
  assert.deepEqual(problems(SPEC, CSS), [])
})

test('#6881 守門抓得到新的值、拿掉的例外、過期的例外，不誤抓別的寫法', () => {
  const add = css => [...CSS, { file: 'x.css', text: css }]
  assert.equal(problems(SPEC, add('.a{font-size:21px}')).length, 1)
  assert.equal(problems(SPEC, add('.a{font:600 9px/1 serif}')).length, 1)
  assert.equal(problems(SPEC, add('@media (max-width:700px){.a{padding:17px 0}}')).length, 1)
  assert.equal(problems(SPEC, add('.xcaret-x{font-size:42px}')).length, 1)
  assert.equal(problems(SPEC.replace('`.m-rl-mark` 30', '`.m-rl-mark` 31'), CSS).length, 2)
  assert.equal(problems(SPEC.replace('`.pair-fp` 15', '`.pair-fp` 15、`.gone` 26'), CSS).length, 1)
  assert.deepEqual(problems(SPEC, add('.a{font-size:var(--fs-2,12px);padding:calc(17px + 1vw);margin:-15px 0 40px;border:5px solid;width:19px}')), [])
})
