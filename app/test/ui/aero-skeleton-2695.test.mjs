import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const RESIDUAL = fileURLToPath(new URL('../golden/aero-skeleton-residual.json', import.meta.url))
const read = f => fs.readFileSync(UI + f, 'utf8').replace(/\r\n/g, '\n')

const LITERAL = /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|gradient/i

export function rulesOf(css) {
  const out = []
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const head = css.slice(i, open).trim()
    let depth = 1, j = open + 1
    while (j < css.length && depth > 0) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++ }
    const decls = css.slice(open + 1, j - 1).split(';').map(x => x.trim()).filter(Boolean).map(x => { const k = x.indexOf(':'); return [x.slice(0, k).trim(), x.slice(k + 1).trim()] })
    out.push({ head, decls })
    i = j
  }
  return out
}

export const skeletonHeads = css => rulesOf(css)
  .filter(r => !r.head.startsWith(':root') && r.decls.some(d => !d[0].startsWith('--')) && r.decls.every(d => d[0].startsWith('--') || !LITERAL.test(d[1]) || /var\(/.test(d[1])))
  .map(r => r.head)

test('#2695 aero.css 只留復古 Aero 的寫死色碼規則：只用變數的上色骨架在共用基底，例外記進基準、只准減少', () => {
  const now = skeletonHeads(read('themes/aero/aero.css'))
  const base = JSON.parse(fs.readFileSync(RESIDUAL, 'utf8'))
  assert.deepEqual(now.filter(h => !base.includes(h)), [], '這些規則只用變數、沒有寫死色碼，要放進 themes/base/style.css，不要加回 aero.css')
  assert.deepEqual(base.filter(h => !now.includes(h)), [], '這些例外已經搬走了，請從 app/test/golden/aero-skeleton-residual.json 刪掉')
})

test('#2695 搬到共用基底的骨架規則真的在基底：基底有 body 與按鈕的上色，aero.css 沒有', () => {
  const baseHeads = rulesOf(read('themes/base/style.css')).map(r => r.head)
  const aeroHeads = rulesOf(read('themes/aero/aero.css')).map(r => r.head)
  for (const h of ['body', 'button,input,select,textarea']) {
    assert.ok(baseHeads.includes(h), h + ' 在共用基底')
    assert.ok(!aeroHeads.includes(h), h + ' 不在 aero.css')
  }
  assert.ok(skeletonHeads('.a{color:var(--x)} .b{color:#fff} .c{color:var(--x);background:#fff}').join() === '.a', '判斷函式本身：只用變數才算骨架，混用寫死色碼的不算')
})
