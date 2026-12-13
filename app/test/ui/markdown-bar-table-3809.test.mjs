import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown as md } from '../../ui/lib/chat/markdown.mjs'

const OWNER = '成員｜手上的事\n佩｜語音標點\n雯｜後台部署完成'
const table = html => {
  const m = /^<div class="md-tablewrap"><table><thead><tr>(.*?)<\/tr><\/thead><tbody>(.*)<\/tbody><\/table><\/div>$/.exec(html)
  if (!m) return null
  const row = s => [...s.matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map(x => x[1])
  return [row(m[1]), ...[...m[2].matchAll(/<tr>(.*?)<\/tr>/g)].map(x => row(x[1]))]
}

test('#3809 擁有者那段全形「｜」連三行：排成 3 列 2 欄，第一行當標題列', () => {
  assert.deepEqual(table(md(OWNER)), [['成員', '手上的事'], ['佩', '語音標點'], ['雯', '後台部署完成']])
  assert.match(md(OWNER), /<th>成員<\/th>/)
})

test('#3809 半形「|」沒有分隔列、半形全形混用、頭尾多一個「｜」都認得', () => {
  const want = [['成員', '手上的事'], ['佩', '語音標點']]
  assert.deepEqual(table(md('成員 | 手上的事\n佩 | 語音標點')), want)
  assert.deepEqual(table(md('成員|手上的事\n佩｜語音標點')), want)
  assert.deepEqual(table(md('｜成員｜手上的事｜\n佩｜語音標點')), want)
})

test('#3809 中間夾著全形分隔列（｜---｜---｜）就拿掉那一行', () => {
  assert.deepEqual(table(md('｜成員｜手上的事｜\n｜---｜---｜\n｜佩｜語音標點｜\n｜雯｜後台部署完成｜')), [['成員', '手上的事'], ['佩', '語音標點'], ['雯', '後台部署完成']])
  assert.deepEqual(table(md('成員｜手上的事\n｜:－－｜－－:｜\n佩｜語音標點')), [['成員', '手上的事'], ['佩', '語音標點']])
})

test('#3809 只有一行、各行欄數不一樣、程式碼裡、「||」與「\\|」都照舊當一般文字', () => {
  assert.equal(md('只有一行｜這樣'), '<p>只有一行｜這樣</p>')
  assert.equal(md('成員｜手上的事\n佩｜語音｜標點'), '<p>成員｜手上的事<br>佩｜語音｜標點</p>')
  assert.equal(md('```\n成員｜手上的事\n佩｜語音標點\n```'), '<pre class="md-code"><code>成員｜手上的事\n佩｜語音標點</code></pre>')
  assert.equal(md('`成員｜手上的事`\n`佩｜語音標點`'), '<p><code>成員｜手上的事</code><br><code>佩｜語音標點</code></p>')
  assert.equal(md('a || b\nc || d'), '<p>a || b<br>c || d</p>')
  assert.equal(md('a \\| b\nc \\| d'), '<p>a | b<br>c | d</p>')
  assert.equal(md('- 佩｜語音標點\n- 雯｜後台部署'), '<ul><li>佩｜語音標點</li><li>雯｜後台部署</li></ul>')
})

test('#3809 前後有段落：段落停在表格前，表格後的字另起一段', () => {
  assert.equal(md(`今天的分工：\n${OWNER}\n\n有問題再說`).replace(/<div class="md-tablewrap">.*<\/div>/, '[表]'), '<p>今天的分工：</p>[表]<p>有問題再說</p>')
})

test('#3809 原本半形加分隔列的表格照舊：對齊、反引號裡的「|」不分欄', () => {
  const t = md('| 名稱 | 數量 |\n|:--|--:|\n| 蘋果 | 3 |\n| `a\\|b` | 4 |')
  assert.ok(t.startsWith('<div class="md-tablewrap"><table><thead><tr><th class="al-l">名稱</th><th class="al-r">數量</th></tr></thead><tbody>'), t)
  assert.equal((t.match(/<tr>/g) || []).length, 3)
})

test('#3809 很多行帶「｜」但欄數一行一變：兩秒內排完、照舊是段落', () => {
  const text = Array.from({ length: 20000 }, (_, k) => (k % 2 ? '佩｜語音｜標點' : '佩｜語音標點')).join('\n')
  const t0 = Date.now()
  const html = renderDocument(text)
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0}ms`)
  assert.ok(!html.includes('<table>'))
})
