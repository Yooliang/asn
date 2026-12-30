import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const CATS = ['me', 'devices', 'accounts', 'security', 'collab', 'look', 'update', 'about']

test('#8612 設定頁共用限寬只有一處定義，值是 40 個間距單位（960 像素）', () => {
  const kit = read('themes/base/kit.css')
  assert.equal((kit.match(/--set-page-max\s*:/g) || []).length, 1)
  assert.match(kit, /--set-page-max:calc\(var\(--sp-5\)\*40\)/)
  assert.match(kit, /--sp-5:24px/)
  for (const f of ['parts/style-settings.css', 'parts/style-chat-media.css', 'parts/parts.css', 'parts/style-shell.css']) {
    assert.doesNotMatch(read(f), /--set-page-max\s*:/, `${f} 不得再定義一份`)
  }
})

test('#8612 設備、帳號、進階、協作、更新、關於與安全性、個人、外觀外層都限寬置中', () => {
  const panel = read('lib/settings/settings-panel.mjs')
  assert.match(panel, /class="list settings panel-set" :data-cat="cat"/, '根元素要帶目前分類，樣式才分得出是哪一頁')
  const css = read('parts/style-settings.css')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].split(',').map(x => x.trim()), m[2]])
  const outerRule = rules.find(([, body]) => body.includes('margin-inline:auto') && body.includes('max-width:var(--set-page-max)'))
  assert.ok(outerRule, '要有外層限寬置中那條規則')
  const want = [...CATS.map(cat => `.list.settings.panel-set[data-cat="${cat}"]`), '.list.settings.panel-set[data-cat^="advanced"]']
  assert.deepEqual([...outerRule[0]].sort(), [...want].sort(), '外層限寬名單要逐頁恰好齊全，拿掉任一頁就紅')
  const secRule = rules.find(([sels, body]) => body.trim() === 'max-width:var(--set-page-max)' && sels.every(x => x.endsWith(' .asn-sec')))
  assert.ok(secRule, '要有區塊跟著放寬那條規則')
  assert.deepEqual([...secRule[0]].sort(), want.map(x => `${x} .asn-sec`).sort(), '區塊放寬名單要逐頁恰好齊全')
  const outer = outerRule[1]
  assert.match(outer, /width:100%/)
  assert.match(outer, /max-width:var\(--set-page-max\)/)
  assert.match(outer, /margin-inline:auto/)
  assert.match(outer, /box-sizing:border-box/)
})

test('#8612 個人、外觀、進階的舊上限改用共用變數，不再各寫一份', () => {
  assert.match(read('parts/style-settings.css'), /\.asn-look-sec\{width:100%;max-width:var\(--set-page-max\)/)
  assert.match(read('parts/style-settings.css'), /\.ad-page\{[^}]*max-width:var\(--set-page-max\)/)
  assert.match(read('parts/style-chat-media.css'), /\.panel-set:has\(> \.m-card-av\) > :not\(\.panel-h\)\{[^}]*max-width:var\(--set-page-max\)/)
  for (const f of ['parts/style-settings.css', 'parts/style-chat-media.css']) {
    assert.doesNotMatch(read(f), /max-width:calc\(var\(--sp-5\)\*33\)/, `${f} 不得留舊的 792 上限`)
  }
  assert.doesNotMatch(read('parts/style-settings.css'), /\.ad-page\{[^}]*max-width:560px/)
})
