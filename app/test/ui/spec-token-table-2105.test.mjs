import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCommentsAndStrings, propertyInitialValues } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const specTokens = spec => {
  const section = spec.replace(/<!--[\s\S]*?-->/g, '').split(/^## 五、/m)[1]?.split(/^### /m)[0] ?? ''
  const found = {}
  const duplicates = []
  for (const row of section.matchAll(/^\| `(--(?:sp|fs|radius)-\d+)` \| (\d+px)(?:（手機 (\d+px)）)? \|/gm)) {
    if (found[row[1]]) duplicates.push(row[1])
    found[row[1]] = row[3] ? [row[2], row[3]] : [row[2]]
  }
  return { found, duplicates }
}

const kitDefinitions = kit => {
  const found = {}
  const add = (token, value) => { (found[token] ??= []).push(value.trim()) }
  for (const def of maskCommentsAndStrings(kit).matchAll(/(?:^|[;{}])[ \t\n\r\f]*(--(?:sp|fs|radius)-\d+|--btn-radius)[ \t\n\r\f]*:([^;}]+)/g)) add(def[1], def[2])
  for (const def of propertyInitialValues(kit)) if (/^--(?:sp|fs|radius)-\d+$/.test(def.name)) add(def.name, def.value)
  return found
}

const diffs = (spec, kit) => {
  const { found: table, duplicates } = specTokens(spec)
  const defs = kitDefinitions(kit)
  const out = duplicates.map(token => `${token} 在規範第五節重複列`)
  for (const token of new Set([...Object.keys(table), ...Object.keys(defs)])) {
    if (token === '--btn-radius') {
      if (JSON.stringify(defs[token]) !== JSON.stringify(table['--radius-1']?.slice(0, 1))) out.push(`--btn-radius 在 kit.css 的定義 ${JSON.stringify(defs[token])} 與規範 --radius-1 的值對不上`)
    } else if (!table[token]) out.push(`${token} 在 kit.css 有定義、規範第五節沒列`)
    else if (JSON.stringify(defs[token] ?? []) !== JSON.stringify(table[token])) out.push(`${token} 規範寫 ${JSON.stringify(table[token])}、kit.css 定義 ${JSON.stringify(defs[token] ?? [])}`)
  }
  return out
}

test('#2105 畫面規範第五節的間距、字級、圓角變數表與 kit.css 定義逐項一致', () => {
  const spec = read('docs/畫面規範.md')
  const kit = read('app/ui/themes/base/kit.css')
  assert.deepEqual(Object.keys(specTokens(spec).found).sort(), ['--fs-1', '--fs-2', '--fs-3', '--fs-4', '--radius-1', '--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-5'], '規範第五節應恰列五檔間距、四檔字級、一檔圓角，掃不到代表表格格式變了、守門可能是空的；新增一檔要同一張 PR 改這支測試')
  assert.deepEqual(diffs(spec, kit), [], '規範第五節與 kit.css 的變數或值對不上，改一邊要同一張 PR 改另一邊')
})

test('#2105 規範變數表對齊檢查抓得到缺列、值不同、手機值對調與作用域外的新定義', () => {
  const spec = read('docs/畫面規範.md')
  const kit = read('app/ui/themes/base/kit.css')
  assert.ok(diffs(spec.replace('| `--radius-1` | 4px |', '| `--radius-9` | 4px |'), kit).length >= 2, '規範把圓角變數寫錯名要抓到')
  assert.ok(diffs(spec.replace('| `--radius-1` | 4px |', '<!-- | `--radius-1` | 4px | -->'), kit).some(d => d.includes('--radius-1')), '規範的列藏進 HTML 註釋要抓到')
  assert.ok(diffs(spec.replace('| `--radius-1` | 4px |', '| `--radius-1` | 9px |\n| `--radius-1` | 4px |'), kit).some(d => d.includes('重複')), '規範同一變數列兩列要抓到')
  assert.ok(diffs(spec, kit.replace('--sp-2:8px', '--sp-2:9px')).some(d => d.includes('--sp-2')), 'kit.css 改了間距值、規範沒跟著改要抓到')
  assert.ok(diffs(spec.replace('11px（手機 12px）', '11px（手機 13px）'), kit).some(d => d.includes('--fs-1')), '規範手機字級與 .m-body 對不上要抓到')
  assert.ok(diffs(spec, kit.replace('.m-body{', '.m-body{--sp-1:6px;')).some(d => d.includes('--sp-1')), 'kit.css 在 .m-body 偷改間距、規範沒寫手機值要抓到')
  assert.ok(diffs(spec, kit + '\n.m-body{--radius-2:99px}').some(d => d.includes('--radius-2')), 'kit.css 在 .m-body 新增規範沒列的圓角變數要抓到')
  assert.ok(diffs(spec, kit + '\n:root{--sp-6:99px}').some(d => d.includes('--sp-6')), 'kit.css 在第二個 :root 新增規範沒列的間距變數要抓到')
  assert.ok(diffs(spec, kit + '\n:root[data-skin="modern"]{--fs-2:99px}').some(d => d.includes('--fs-2')), 'kit.css 在外觀作用域覆寫字級、規範沒寫要抓到')
  assert.ok(diffs(spec, kit.replace('--btn-radius:4px', '--btn-radius:9px')).some(d => d.includes('--btn-radius')), 'kit.css 改了按鈕圓角預設、與規範 --radius-1 對不上要抓到')
  assert.deepEqual(diffs(spec, kit + '\n/* --radius-2:99px */'), [], 'kit.css 註釋裡的假定義不算')
})
