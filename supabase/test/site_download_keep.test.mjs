// 官網下載區「Edge 擋下載時怎麼辦」（0.2.28）：三個步驟、示意圖存在、用白話不寫技術名詞
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'site', 'public')
const html = readFileSync(path.join(root, 'index.html'), 'utf8')
const section = html.slice(html.indexOf('<section id="download">'), html.indexOf('</section>', html.indexOf('<section id="download">')))
const keep = section.slice(section.indexOf('id="edge-keep"'))

test('下載區有 Edge 擋下載的說明：按「…」→「保留」→「仍要保留」', () => {
  assert.ok(section.includes('id="edge-keep"'), '下載區裡要有這段說明')
  const steps = [...keep.matchAll(/<li><b>\d<\/b><div><strong>([^<]+)<\/strong><span>([^<]+)<\/span><\/div><\/li>/g)].map(m => m[1] + m[2])
  assert.equal(steps.length, 3)
  assert.match(steps[0], /按「…」/)
  assert.match(steps[1], /選「保留」/)
  assert.match(steps[2], /按「仍要保留」/)
  assert.match(keep, /不常下載/)
})

test('示意圖（首頁改版 #3957：改成頁內畫的示意，純裝飾）存在，說明不寫技術名詞', () => {
  assert.match(keep, /<div class="edgedemo" aria-hidden="true">/)
  assert.match(keep, /在下載清單裡，按檔案右邊的「…」/)
  assert.doesNotMatch(keep, /SmartScreen|簽章|簽名|憑證|signature|certificate/i)
})
