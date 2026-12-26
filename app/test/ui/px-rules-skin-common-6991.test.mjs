import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SPEC = fs.readFileSync(path.join(root, 'docs/畫面規範.md'), 'utf8')
const CSS = fs.readFileSync(path.join(root, 'app/ui/themes/shared/skin-common.css'), 'utf8')

const fontExempt = spec => {
  const section = spec.replace(/<!--[\s\S]*?-->/g, '').split(/^### 五之二、/m)[1]?.split(/^##+ /m)[0] ?? ''
  const table = section.split('**字級的例外')[1]?.split(/^\*\*/m)[0] ?? ''
  return table.split('\n').filter(l => /^\| /.test(l)).slice(1).flatMap(l => [...l.split('|')[3].matchAll(/`([^`]+)` ([\d.]+)(?:／([\d.]+))?/g)]
    .flatMap(m => [m[2], m[3]].filter(Boolean).map(px => ({ selector: m[1], px: Number(px) }))))
}

const selectorsOf = text => text.split(/,(?![^()[\]]*[)\]])/).map(s => s.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim())

function declarations(css) {
  const out = []
  for (const m of maskCommentsAndStrings(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const d of m[2].split(';')) {
      const hit = /^\s*(font|font-size|(?:padding|margin)(?:-[a-z]+)*|(?:row-|column-|grid-)?gap)\s*:([\s\S]+)$/i.exec(d)
      if (hit) out.push({ selectors: selectorsOf(m[1]), prop: hit[1].toLowerCase(), value: hit[2].trim() })
    }
  }
  return out
}

const pxOf = value => [...value.replace(/var\([^()]*\)/g, '').matchAll(/(?<![\w.-])(-?)(\d*\.?\d+(?:e[+-]?\d+)?)px/gi)].map(m => ({ neg: m[1] === '-', px: Number(m[2]) }))
const endsWithSelector = (selectors, wanted) => selectors.some(s => s === wanted || (s.endsWith(wanted) && /[\s>]$/.test(s.slice(0, -wanted.length))))

function hardcoded(spec, css) {
  const exempt = fontExempt(spec)
  const kept = []
  const bad = []
  for (const d of declarations(css)) {
    const where = `${d.selectors.at(-1)} ${d.prop}`
    if (d.prop.startsWith('font')) {
      for (const { px } of d.prop === 'font' ? pxOf(d.value).slice(0, 1) : pxOf(d.value)) {
        if (exempt.some(e => e.px === px && endsWithSelector(d.selectors, e.selector))) kept.push(`${where} ${px}px`)
        else bad.push(`${where} ${px}px`)
      }
    } else if (!/\b(?:calc|clamp|env|min|max)\(/i.test(d.value)) {
      for (const { neg, px } of pxOf(d.value)) {
        if (neg || px <= 3 || px >= 26) kept.push(`${where} ${neg ? '-' : ''}${px}px`)
        else bad.push(`${where} ${px}px`)
      }
    }
  }
  return { kept, bad }
}

const KEPT = [
  ':root[data-skin=" "] .m-head:not(.m-chathead) .m-title font-size 22px',
  ':root[data-skin=" "] .mbar-plate .dp.xs>span font-size 10px',
  ':root[data-skin=" "] .mbar-room font-size 10px',
  ':root[data-skin=" "] .list-pane>.me .me-info gap 1px',
  ':root[data-skin=" "] .list-pane>.me .nick-input padding 3px',
  ':root[data-skin=" "] .list-pane>.me .status-sel padding 3px',
  ':root[data-skin=" "] .compose-main>.toolbar .picker button font-size 18px',
]
const normalize = list => list.map(s => s.replace(/data-skin="\s*"/g, 'data-skin=" "'))

test('#6991 skin-common.css 剩下的寫死字級與間距都在畫面規範五之二的例外表上，其餘都已換成變數', () => {
  assert.ok(fontExempt(SPEC).length >= 25, '規範五之二的字級例外表讀不出來')
  const { kept, bad } = hardcoded(SPEC, CSS)
  assert.deepEqual(bad, [], 'skin-common.css 出現例外表以外的寫死 px，要照五之二的合併表換成 var(--fs-*)／var(--sp-*)')
  assert.deepEqual(normalize(kept), KEPT, 'skin-common.css 照留的寫死 px 恰為這七處（字級例外四處、0～3px 微調三處），新增要先上例外表並更新這支守門')
})

test('#6991 守門抓得到表外的新值與換回 px 的那一處，不誤抓變數、例外與 0～3px 微調', () => {
  const red = css => hardcoded(SPEC, css).bad.length
  assert.equal(red(CSS.replace('font-size:var(--fs-2);line-height:1.55', 'font-size:14.5px;line-height:1.55')), 1, '泡泡內文換回 14.5px 要紅')
  assert.equal(red(CSS.replace('.msgs{padding:var(--sp-3) var(--sp-4);gap:var(--sp-2)}', '.msgs{padding:14px 18px;gap:10px}')), 3, '.msgs 換回 14px 18px／10px 要紅')
  assert.equal(red(CSS.replace('justify-content:center;gap:var(--sp-1)}', 'justify-content:center;gap:5px}')), 1, '手機分頁 gap 換回 5px 要紅')
  assert.equal(red(CSS.replace('.mbar-room{', '.mbar-room{padding:6px;')), 1, '新增表外的間距要紅')
  assert.equal(red(CSS + '\n.x .m-title{font-size:21px}'), 1, '例外選擇器配表外的值要紅')
  assert.equal(red(CSS + '\n.xm-title{font-size:22px}'), 1, '名字只是結尾相同不冒充例外')
  assert.equal(red(CSS + '\n.a{font:600 13px/1.4 sans-serif}'), 1, 'font 簡寫的字級也要抓')
  assert.equal(red(CSS + '\n.a{font-size:var(--fs-2,12px);padding:calc(10px + 1vw);margin:-6px 0 40px;gap:2px;border:5px solid;width:19px}'), 0)
  assert.equal(red(CSS + '\n/* .a{font-size:13px} */ .b{content:"padding:6px"}'), 0, '註釋與字串不算')
})
