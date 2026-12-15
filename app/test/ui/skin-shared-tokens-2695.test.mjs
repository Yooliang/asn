import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n')
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

const SKIP_DIRS = new Set(['vendor', 'node_modules'])

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(css|mjs|js|html)$/.test(e.name)) out.push(p)
  }
  return out
}

const rootVars = css => {
  const names = new Set()
  for (const [, body] of strip(css).matchAll(/:root\s*\{([^}]*)\}/g)) for (const [, n] of body.matchAll(/(--[\w-]+)\s*:/g)) names.add(n)
  return names
}

const aeroPath = path.join(UI, 'themes/aero/aero.css')
const usedOutsideAero = new Set()
for (const f of walk(UI)) {
  if (f === aeroPath) continue
  for (const [, n] of strip(fs.readFileSync(f, 'utf8')).matchAll(/var\(\s*(--[\w-]+)/g)) usedOutsideAero.add(n)
}

const aero = rootVars(read('themes/aero/aero.css'))
const base = rootVars(read('themes/base/style.css'))
const modern = new Set([...strip(read('themes/modern/modern.css')).matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
const line = new Set([...strip(read('themes/line/line.css')).matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))

test('#2695 aero.css 的根變數，只要在 aero.css 以外被用到，就要在共用基底或現代與 LINE 兩邊都有定義', () => {
  const bad = [...aero].filter(n => usedOutsideAero.has(n) && !base.has(n) && !(modern.has(n) && line.has(n)))
  assert.deepEqual(bad, [], '這些變數只定義在復古 Aero，現代或 LINE 載入時沒有值：' + bad.join('、'))
})

test('#2695 三套外觀共用的狀態色與用量色變數定義在共用基底，不在 aero.css', () => {
  const shared = ['--busy', '--away', '--offline', '--warn-bg', '--warn-line', '--close', '--usage-claude', '--usage-dot', '--usage-hot-fg']
  for (const n of shared) {
    assert.ok(base.has(n), n + ' 要在 themes/base/style.css 的根變數')
    assert.ok(!aero.has(n), n + ' 不該再定義在 aero.css')
  }
})
