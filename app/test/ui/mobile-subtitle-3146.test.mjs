// #3146：手機標題列副標超出時要有省略號。.m-conn 是 flex，ellipsis 只對裡面的 .m-conn-tx 生效
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

test('#3146：m.html、窄版清單與手機框元件每一行副標的字都包在 .m-conn-tx 裡', () => {
  const lines = (read('pages/m/m.html') + read('pages/list/list.html') + read('parts/phone-frame.mjs')).split('\n').filter(l => l.includes('<div class="m-conn"'))
  assert.ok(lines.length >= 5, `只找到 ${lines.length} 行`)
  for (const l of lines) assert.match(l, /<div class="m-conn"[^\n]*?>(<span class="dot"[^\n]*?<\/span>)?<span class="m-conn-tx">/, l.trim())
})

test('#3146：.m-conn-tx 可以縮、超出顯示省略號', () => {
  assert.match(read('themes/base/mobile.css'), /\.m-conn-tx\{[^}]*min-width:0[^}]*overflow:hidden[^}]*text-overflow:ellipsis/)
})
