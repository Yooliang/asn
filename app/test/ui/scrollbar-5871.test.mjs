import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripCssComments } from '../helpers/name-key-strip.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
const rel = f => path.relative(UI, f).split(path.sep).join('/')
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const SHEET = 'themes/base/shared-look.css'

function scrollbarRules(css) {
  const out = []
  for (const [, sel, body] of stripCssComments(css).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (/scrollbar/i.test(sel) || /scrollbar-(width|color|gutter)/i.test(body)) out.push({ sel: sel.trim().replace(/\s+/g, ' '), body: body.trim() })
  }
  return out
}

const ALLOWED_HIDDEN = [
  'parts/style-settings.css|.term-view-screen .xterm-viewport::-webkit-scrollbar',
  'parts/style-settings.css|.term-view-screen::-webkit-scrollbar',
  'parts/style-settings.css|.term-view-screen::-webkit-scrollbar-thumb',
  'parts/style-shell.css|.tabbar::-webkit-scrollbar',
  'themes/base/group.css|.m-act .wake-tags',
  'themes/base/group.css|.m-act .wake-tags::-webkit-scrollbar',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar-corner',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar-thumb',
]
const GLOBAL = sel => sel.split(',').every(s => /^\*?::-webkit-scrollbar(-[a-z]+)?(:hover|:active)?$/.test(s.trim()))

test('#5871 全站捲軸只有一份：共用規則只在 shared-look.css；其他捲軸規則只准是原本就藏捲軸的那幾處（終端、分頁列、wake-tags）', () => {
  const found = []
  for (const f of walk(UI).filter(f => f.endsWith('.css'))) {
    for (const r of scrollbarRules(read(f))) found.push({ file: rel(f), ...r })
  }
  const global = found.filter(r => GLOBAL(r.sel))
  assert.ok(global.length > 0, '要有全站共用的捲軸規則')
  assert.deepEqual([...new Set(global.map(r => r.file))], [SHEET], '全站捲軸規則只准寫在 shared-look.css')
  assert.deepEqual(found.filter(r => !GLOBAL(r.sel)).map(r => `${r.file}|${r.sel}`).sort(), [...ALLOWED_HIDDEN].sort(), '新增的捲軸規則要用共用那一份，不各寫一份')
})

test('#5871 腳本與頁面也不另寫捲軸樣式', () => {
  const hits = walk(UI).filter(f => /\.(m?js|html)$/.test(f)).filter(f => /::-webkit-scrollbar|scrollbar-(width|color|gutter)/i.test(read(f))).map(rel)
  assert.deepEqual(hits, [])
})

test('#5871 捲軸照設計稿：只在滑鼠這類精準指標套（手機不套）；沒有上下箭頭、軌道透明、寬 8px 圓角細滑塊；顏色取各外觀的 --muted，平常 35%、滑過 55%、拖動 75%', () => {
  const css = stripCssComments(read(path.join(UI, SHEET)))
  const media = css.match(/@media \(pointer:fine\)\{((?:[^{}]*\{[^{}]*\})*)\}/)
  assert.ok(media, '共用捲軸規則要包在 @media (pointer:fine) 裡')
  const rules = Object.fromEntries(scrollbarRules(media[1]).map(r => [r.sel, r.body]))
  const bodyOf = part => Object.entries(rules).find(([sel]) => sel.split(',').map(s => s.trim()).includes(part))?.[1] ?? ''
  for (const part of ['::-webkit-scrollbar', '*::-webkit-scrollbar']) assert.match(bodyOf(part), /width:8px;height:8px;background:transparent/, part)
  for (const part of ['*::-webkit-scrollbar-track', '*::-webkit-scrollbar-corner']) assert.match(bodyOf(part), /^background:transparent$/, part)
  assert.match(bodyOf('*::-webkit-scrollbar-button'), /display:none/)
  assert.match(bodyOf('*::-webkit-scrollbar-thumb'), /background:color-mix\(in srgb,var\(--muted\) 35%,transparent\);border-radius:var\(--radius-1\)/)
  assert.match(bodyOf('*::-webkit-scrollbar-thumb:hover'), /var\(--muted\) 55%/)
  assert.match(bodyOf('*::-webkit-scrollbar-thumb:active'), /var\(--muted\) 75%/)
  assert.equal(scrollbarRules(css.replace(media[0], '')).filter(r => GLOBAL(r.sel)).length, 0, '共用規則都在 media 裡')
})

test('#5871 不用標準的 scrollbar-color：Chromium 121 起有它就改用標準屬性，滑過、拖動變深就做不出來', () => {
  for (const f of walk(UI).filter(f => f.endsWith('.css'))) assert.doesNotMatch(stripCssComments(read(f)), /scrollbar-color/i, rel(f))
})

test('#5871 原本藏捲軸的地方比共用規則優先：選擇器都帶 class，共用規則只用 * 與偽元素', () => {
  for (const key of ALLOWED_HIDDEN) assert.match(key.split('|')[1], /\.[a-z]/, key)
})
