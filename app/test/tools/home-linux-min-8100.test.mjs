import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const home = read('../../../site_official/public/index.html')

const linuxCard = html => {
  const card = html.match(/<div class="dl">\s*<h3>[\s\S]*?<\/svg>Linux<\/h3>([\s\S]*?)<\/div>\s*<\/div>/)?.[1] ?? ''
  return card.match(/<p>([\s\S]*?)<\/p>/)?.[1] ?? ''
}

test('#8100 官網 Linux 那一格寫明最低版本：Ubuntu 22.04、Debian 12', () => {
  const text = linuxCard(home)
  assert.ok(text, '首頁找不到 Linux 下載那一格')
  assert.match(text, /Ubuntu 22\.04/)
  assert.match(text, /Debian 12/)
})
