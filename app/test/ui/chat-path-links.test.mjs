import test from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const seen = html => html.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&(quot|gt|lt|amp|#39);/g, (_, k) => ({ quot: '"', gt: '>', lt: '<', amp: '&', '#39': "'" }[k]))
const keeps = s => assert.equal(seen(renderMarkdown(s)), s)

test('#8001 夥伴回的檔案連結：檔名和路徑都看得到', () => {
  for (const s of ['改了 [core.mjs](/home/it/asn/core.mjs:42)', '見 [README](docs/README.md) 第 3 節', '[報表](file:///D:/a.pdf)', '[檔](D:/x:D/a_b_c.md)', '[客服](tel:0212345678)', '[目錄](#top)']) keeps(s)
  assert.ok(!renderMarkdown('[報表](file:///D:/a.pdf)').includes('<a '))
  assert.equal(renderMarkdown('[**core**](/a/b)'), '<p>[<strong>core</strong>](/a/b)</p>')
})

test('沒放進程式碼框的程式和電話，括號裡的字不會不見', () => {
  for (const s of ['handlers[0](event) 會先跑', '電話：[02](1234-5678)']) keeps(s)
})

test('網址連結照舊；會執行程式的假網址只留文字；檔案預覽照舊只顯示連結的字', () => {
  assert.equal(renderMarkdown('[首頁](https://a.tw/x)'), '<p><a href="https://a.tw/x" rel="noopener noreferrer nofollow">首頁</a></p>')
  for (const u of ['javascript:alert(1)', 'JavaScript:x', 'data:text/html,x', 'vbscript:x', '<javascript:x>']) assert.equal(renderMarkdown(`[按我](${u})`), '<p>按我</p>')
  assert.match(renderDocument('見 [README](docs/README.md) 第 3 節'), /<p>見 README 第 3 節<\/p>/)
})

test('檔案的萬用字元和程式註解，星號照原樣', () => {
  for (const s of ['**/*.js 和 **/*.ts', 'src/*.js,lib/*.ts', '*.js;*.ts', '/* 註解 */ int a; /* 又一個 */', 'a/**/b/**/c']) keeps(s)
  assert.equal(renderMarkdown('*a/b* 和 **c/d**'), '<p><em>a/b</em> 和 <strong>c/d</strong></p>')
})

test('「>100 元」是大於，不是引用；引用照舊', () => {
  for (const s of ['>100 元要主管簽', '金額\n>100 元要主管簽', '>=5 台']) keeps(s)
  assert.equal(renderMarkdown('> 100 元'), '<blockquote><p>100 元</p></blockquote>')
  assert.equal(renderMarkdown('>引用'), '<blockquote><p>引用</p></blockquote>')
})
