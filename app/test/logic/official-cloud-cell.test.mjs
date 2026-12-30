import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const html = fs.readFileSync(new URL('../../../site_official/public/index.html', import.meta.url), 'utf8')
const cell = /<div class="dl cloudbox">[\s\S]*?<\/div>/.exec(html)?.[0] ?? ''

test('官網下載區：雲端主機和雲端代理同一格、同一行指令，指令下面列出適用的雲端代理', () => {
  assert.match(cell, /<\/svg>Linux 雲端主機\/雲端代理<\/h3>/)
  assert.match(cell, /<code class="cmd">curl -fsSL https:\/\/www\.myasn\.app\/install\.sh \| sh<\/code>\s*<p>適用雲端代理：Claude Duet、OpenAI dots、Gemini agent、Grok Bot、Muse<\/p>/)
  assert.ok(!html.includes('在 App 的設備頁按「＋雲端代理」'), '舊的說明不再出現')
})
