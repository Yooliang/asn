import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const line = read('ui/themes/line/line.css')
const rules = [...line.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].split(',').map(s => s.trim()), body: m[2] }))
const root = name => line.match(new RegExp(`--${name}:(#[0-9a-f]{6})`))[1]
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
const valueOf = (sel, prop) => rules.filter(r => r.sel.includes(`:root[data-skin="line"] ${sel}`)).flatMap(r => [...r.body.matchAll(/(?:^|;)([\w-]+):([^;]+)/g)]).filter(m => m[1] === prop).at(-1)?.[2]
const inked = v => { const name = v?.match(/^var\(--([\w-]+)\)$/)?.[1]; return name ? root(name) : v }

test('#6827 LINE 外觀手機版的淡藍底：抬頭的狀態與人數、讀不到的說明與重試都讀得清楚', () => {
  const bg = root('line-bg')
  assert.ok(ratio(root('muted'), bg) < 4.5, '一般的灰字放在淡藍底上不夠清楚，所以才要換')
  for (const [sel, prop] of [['.m-chat .m-plate-head', '--muted'], ['.m-chat .conv-main > .asn-status', '--muted'], ['.m-chat .conv-main > .asn-status .asn-status-retry', 'color']]) {
    const v = valueOf(sel, prop)
    assert.ok(v, `${sel} 要指定淡藍底用的字色`)
    assert.ok(ratio(inked(v), bg) >= 4.5, `${sel} 的字色對比不到 4.5`)
  }
})

test('#6827 群組讀不到的說明不貼著對話區左緣', () => {
  assert.match(read('ui/themes/base/style.css'), /\.conv-main > \.asn-status\{padding:var\(--sp-2\) 14px 0\}/)
})
