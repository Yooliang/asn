import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.name === 'vendor' || e.name === 'node_modules') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const files = walk(UI).filter(f => /\.(html|mjs|js|css)$/.test(f))
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const rel = f => path.relative(UI, f).replace(/\\/g, '/')

test('#2425 P8 反灰原因：只有一種寫法 asn-why，舊的 menu-why、m-opt-why、launch-why 不再出現', () => {
  const left = files.filter(f => /\b(menu-why|m-opt-why|launch-why)\b/.test(read(f))).map(rel)
  assert.deepEqual(left, [])
})

test('#2425 P8 反灰原因：樣式只在 kit.css 定義一次，12px、灰色，其他樣式檔不再自己定', () => {
  const defs = files.filter(f => f.endsWith('.css')).flatMap(f => (read(f).match(/[^{}\n]*\.asn-why[^{}\n]*\{[^}]*\}/g) ?? []).map(r => `${rel(f)}: ${r}`))
  assert.equal(defs.length, 1, defs.join('\n'))
  assert.ok(defs[0].startsWith('themes/base/kit.css:'))
  assert.match(defs[0], /color:var\(--muted\)/)
  assert.match(defs[0], /font-size:var\(--why-fs\)/)
  assert.match(read(path.join(UI, 'themes/base/kit.css')), /--why-fs:12px/)
  assert.match(defs[0], /text-spacing-trim:space-all/)
})

test('#2425 P8 反灰原因：電腦選單、功能列「更多」、設備選卡、手機選卡與窄版「⋯」選單都走 asn-why，原因行在項目名稱後面', () => {
  const where = f => (read(path.join(UI, f)).match(/<small class="asn-why"/g) ?? []).length
  assert.equal(where('lib/chat/actionbar.mjs'), 2)
  assert.equal(where('lib/roster/narrow-ops-sheet.mjs'), 1)
  assert.equal(where('pages/list/list.html'), 5)
  assert.equal(where('pages/m/m.html'), 2)
})
