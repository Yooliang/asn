import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripCssComments } from '../helpers/name-key-strip.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.name !== 'vendor').flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
const rel = f => path.relative(UI, f).split(path.sep).join('/')
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const SHEET = 'themes/base/shared-look.css'
const cssFiles = () => walk(UI).filter(f => f.endsWith('.css'))

function scrollbarRules(css) {
  const out = []
  for (const [, sel, body] of stripCssComments(css).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (/scrollbar/i.test(sel) || /scrollbar-(width|color|gutter)/i.test(body)) out.push({ sel: sel.trim().replace(/\s+/g, ' '), body: body.trim() })
  }
  return out
}
const parts = sel => sel.split(',').map(s => s.trim())
const GLOBAL_PART = /^::-webkit-scrollbar(-[a-z]+)?(:hover|:active)?$/
const isGlobal = sel => parts(sel).every(s => GLOBAL_PART.test(s))
function specificity(sel) {
  const s = sel.replace(/::[a-z-]+/g, () => ' E ')
  const b = (s.match(/\.[\w-]+|\[[^\]]*\]|:[a-z-]+/g) ?? []).length
  const c = (s.match(/(^|[\s>+~])([a-z][\w-]*|E)/gi) ?? []).length
  return [0, b, c]
}
function block(css, head) {
  const at = css.indexOf(head + '{')
  if (at < 0) return null
  let depth = 0
  let i = at + head.length
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) break
  }
  return { whole: css.slice(at, i + 1), body: css.slice(at + head.length + 1, i) }
}
const MEDIA = '@media (pointer:fine)'
const SUPPORTS = '@supports (color:color-mix(in srgb,red 50%,transparent))'
const gt = (x, y) => x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]

const ALLOWED_HIDDEN = [
  'parts/style-settings.css|.term-view-screen .xterm-viewport::-webkit-scrollbar',
  'parts/style-settings.css|.term-view-screen::-webkit-scrollbar',
  'parts/style-settings.css|.term-view-screen::-webkit-scrollbar-thumb',
  'parts/style-shell.css|.tabbar::-webkit-scrollbar',
  'themes/base/group.css|.m-act .wake-tags',
  'themes/base/group.css|.m-act .wake-tags::-webkit-scrollbar',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar-corner',
  'themes/base/shared-look.css|.term-view-screen::-webkit-scrollbar-thumb,.term-view-screen::-webkit-scrollbar-thumb:hover,.term-view-screen::-webkit-scrollbar-thumb:active',
]

test('#5871 全站捲軸只有一份：共用規則只在 shared-look.css；其他捲軸規則只准是原本就藏捲軸的那幾處（終端、分頁列、wake-tags）', () => {
  const found = cssFiles().flatMap(f => scrollbarRules(read(f)).map(r => ({ file: rel(f), ...r })))
  const global = found.filter(r => isGlobal(r.sel))
  assert.ok(global.length > 0, '要有全站共用的捲軸規則')
  assert.deepEqual([...new Set(global.map(r => r.file))], [SHEET], '全站捲軸規則只准寫在 shared-look.css')
  assert.deepEqual(found.filter(r => !isGlobal(r.sel)).map(r => `${r.file}|${r.sel}`).sort(), [...ALLOWED_HIDDEN].sort(), '新增的捲軸規則要用共用那一份，不各寫一份')
})

test('#5871 腳本與頁面也不另寫捲軸樣式（含 :style 的駝峰寫法）', () => {
  const hits = walk(UI).filter(f => /\.(m?js|html)$/.test(f)).filter(f => /::-webkit-scrollbar|scrollbar-(width|color|gutter)|scrollbar(Width|Color|Gutter)/.test(read(f))).map(rel)
  assert.deepEqual(hits, [])
})

test('#5871 捲軸照設計稿：只在滑鼠這類精準指標套（手機不套）；沒有上下箭頭、軌道透明、寬 8px 圓角細滑塊；顏色取各外觀的 --muted，支援 color-mix 時平常 35%、滑過 55%、拖動 75%，不支援時整條用 --muted、不會變透明', () => {
  const css = stripCssComments(read(path.join(UI, SHEET)))
  const media = block(css, MEDIA)
  assert.ok(media, '共用捲軸規則要包在 @media (pointer:fine) 裡')
  const mix = block(media.body, SUPPORTS)
  assert.ok(mix, 'color-mix 的顏色要包在 @supports 裡，不支援的引擎才會留在 --muted')
  const base = scrollbarRules(media.body.replace(mix.whole, ''))
  const bodyOf = (rules, part) => rules.find(r => parts(r.sel).includes(part))?.body ?? ''
  assert.equal(bodyOf(base, '::-webkit-scrollbar'), 'width:8px;height:8px;background:transparent')
  for (const p of ['::-webkit-scrollbar-track', '::-webkit-scrollbar-corner']) assert.equal(bodyOf(base, p), 'background:transparent', p)
  assert.equal(bodyOf(base, '::-webkit-scrollbar-button'), 'display:none')
  assert.equal(bodyOf(base, '::-webkit-scrollbar-thumb'), 'background:var(--muted);border-radius:var(--radius-1)')
  assert.doesNotMatch(media.body.replace(mix.whole, ''), /color-mix\(in srgb,var/, '@supports 外面不放 color-mix：含 var() 的宣告一律當合法，會蓋掉 --muted')
  const tinted = scrollbarRules(mix.body)
  const thumb = (p, n) => assert.equal(bodyOf(tinted, p), `background:color-mix(in srgb,var(--muted) ${n}%,transparent)`, p)
  thumb('::-webkit-scrollbar-thumb', 35); thumb('::-webkit-scrollbar-thumb:hover', 55); thumb('::-webkit-scrollbar-thumb:active', 75)
  assert.equal(scrollbarRules(css.replace(media.whole, '')).filter(r => isGlobal(r.sel)).length, 0, '共用規則都在 media 裡')
})

test('#5871 不用標準的 scrollbar-color：Chromium 121 起有它就改用標準屬性，滑過、拖動變深就做不出來', () => {
  for (const f of cssFiles()) assert.doesNotMatch(stripCssComments(read(f)), /scrollbar-color/i, rel(f))
})

test('#5871 原本藏捲軸的地方都蓋得過共用規則（含滑過、拖動）：同一個偽元素，每個狀態的優先度都要嚴格比共用的高，不靠寫在前後', () => {
  const css = stripCssComments(read(path.join(UI, SHEET)))
  const globals = scrollbarRules(block(css, MEDIA).body).flatMap(r => parts(r.sel))
  const hidden = cssFiles().flatMap(f => scrollbarRules(read(f))).filter(r => !isGlobal(r.sel)).flatMap(r => parts(r.sel))
  for (const g of globals) {
    const [pseudo, state = ''] = g.split(/(?=:hover|:active)/)
    for (const h of hidden.filter(h => h.endsWith(pseudo) || h.endsWith(pseudo + ':hover') || h.endsWith(pseudo + ':active'))) {
      const owner = h.replace(/(:hover|:active)$/, '').slice(0, -pseudo.length)
      const same = hidden.find(x => x === owner + pseudo + state) ?? (state ? null : h)
      assert.ok(same, `${owner}${pseudo} 沒寫 ${state}，滑過或拖動時會被共用規則蓋掉`)
      assert.ok(gt(specificity(same), specificity(g)), `${same} 要比 ${g} 優先`)
    }
  }
})
