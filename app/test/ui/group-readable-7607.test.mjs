import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const line = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const root = name => line.match(new RegExp(`--${name}:(#[0-9a-f]{6})`))[1]
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
const ruleOf = (sel, prop) => [...line.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(m => m[1].split(',').some(s => s.trim() === `:root[data-skin="line"] ${sel}`)).map(m => m[2].match(new RegExp(`(?:^|;)${prop}:([^;]+)`))?.[1]).filter(Boolean).at(-1)

test('#7607 LINE 外觀手機版的淡藍底：抬頭的狀態、人數、讀不到的說明與「重試」對比都到 4.5', () => {
  const head = '.m-chat .m-plate-head'
  for (const sel of [`${head} .m-plate-sub`, `${head} .m-plate.is-offline .m-plate-sub`, `${head} .m-plate-count`, '.msgs .asn-status.k-unreadable', '.msgs .asn-status-retry']) {
    const name = ruleOf(sel, 'color')?.match(/^var\(--([\w-]+)\)$/)?.[1]
    assert.ok(name, `${sel} 要用變數指定字色`)
    const r = ratio(root(name), root('line-bg'))
    assert.ok(r >= 4.5, `${sel} 對比 ${r.toFixed(2)}，不到 4.5`)
  }
  assert.equal(ruleOf('.msgs .asn-status-retry', 'text-decoration'), 'underline', '「重試」跟說明同色，靠底線看得出能按')
})
