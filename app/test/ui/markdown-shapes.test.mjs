import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown as md } from '../../ui/lib/chat/markdown.mjs'

const link = (url, text = url) => `<a href="${url}" rel="noopener noreferrer nofollow">${text}</a>`

test('#7448 算式和檔名裡的星號不會不見', () => {
  assert.equal(md('2*3*4=24'), '<p>2*3*4=24</p>')
  assert.equal(md('5*3 和 2*4'), '<p>5*3 和 2*4</p>')
  assert.equal(md('a*b*c.txt'), '<p>a*b*c.txt</p>')
  assert.equal(md('這*很*重要'), '<p>這<em>很</em>重要</p>')
  assert.equal(md('改成*new*版'), '<p>改成<em>new</em>版</p>')
  assert.equal(md('v2**重點**'), '<p>v2<strong>重點</strong></p>')
})

test('#7448 網址裡有括號的連結接得完整', () => {
  const u = 'https://zh.wikipedia.org/wiki/臺灣_(消歧義)'
  assert.equal(md(`看[臺灣](${u})這頁`), `<p>看${link(u, '臺灣')}這頁</p>`)
  assert.equal(md(`（[臺灣](${u} "標題")）`), `<p>（${link(u, '臺灣')}）</p>`)
  assert.equal(md('[a](https://a.example/x) (b)'), `<p>${link('https://a.example/x', 'a')} (b)</p>`)
  assert.equal(md('[a](https://a.example/(b)'), `<p>${link('https://a.example/(b', 'a')}</p>`)
  assert.equal(md('[壞的](javascript:alert(1)) 後面'), '<p>壞的 後面</p>')
  const t = Date.now()
  md('[a](https://a.example/' + '('.repeat(3900)); md('[a](x' + '(b)'.repeat(1300) + '(')
  assert.ok(Date.now() - t < 500, '很多括號也不會卡住')
})

test('#7448 圖片寫法顯示成連結，不多一個驚嘆號；沒寫說明就顯示網址', () => {
  const u = 'https://d.example/p.png'
  assert.equal(md(`![圖](${u})`), `<p>${link(u, '圖')}</p>`)
  assert.equal(md(`![](${u}) 和 [](${u})`), `<p>${link(u)} 和 ${link(u)}</p>`)
  assert.equal(md(`\\![圖](${u})`), `<p>!${link(u, '圖')}</p>`)
  assert.ok(!md(`![圖](${u})`).includes('<img'))
})

test('#7448 待辦清單的 [ ] 與 [x] 顯示成方框', () => {
  assert.equal(md('- [ ] 還沒做\n- [x] 做好了\n- [X] 也好了\n- [a] 別的'), '<ul><li>☐ 還沒做</li><li>☑ 做好了</li><li>☑ 也好了</li><li>[a] 別的</li></ul>')
  assert.equal(md('- [ ] 上層\n  - [x] 下層'), '<ul><li>☐ 上層<ul><li>☑ 下層</li></ul></li></ul>')
  assert.equal(md('- [x](https://a.example/x)'), `<ul><li>${link('https://a.example/x', 'x')}</li></ul>`)
  assert.equal(md('1. [x] 編號的照舊'), '<ol><li>[x] 編號的照舊</li></ol>')
})

test('#7448 表格格子裡的 <br> 換行，別的地方與別的標籤照原樣', () => {
  const cell = t => /<td>([\s\S]*?)<\/td>/.exec(md(`| 項目 | 說明 |\n|---|---|\n| ${t} | b |`))[1]
  assert.equal(cell('一<br>二<br/>三<BR />四'), '一<br>二<br>三<br>四')
  assert.equal(cell('**一<br>二**'), '<strong>一<br>二</strong>')
  assert.equal(cell('`<br>`'), '<code>&lt;br&gt;</code>')
  assert.equal(cell('<br onload=x><b>'), '&lt;br onload=x&gt;&lt;b&gt;')
  assert.equal(md('一<br>二'), '<p>一&lt;br&gt;二</p>')
  assert.ok(renderDocument('| a | b |\n|---|---|\n| 一<br>二 | c |').includes('一<br>二'))
})

test('#7448 www. 開頭的網址也能點，打開用 https', () => {
  const www = u => `<a href="https://${u}" rel="noopener noreferrer nofollow">${u}</a>`
  assert.equal(md('官網www.example.com.tw，請看'), `<p>官網${www('www.example.com.tw')}，請看</p>`)
  assert.equal(md('看 www.example.com/a?b=1&c=2。'), `<p>看 <a href="https://www.example.com/a?b=1&amp;c=2" rel="noopener noreferrer nofollow">www.example.com/a?b=1&amp;c=2</a>。</p>`)
  for (const t of ['www', 'www.', 'www.x', 'wwwa.example.com', 'a@www.example.com', 'xwww.example.com']) assert.ok(!md(t).includes('<a '), t)
  assert.equal(md('https://www.example.com'), `<p>${link('https://www.example.com')}</p>`)
  assert.equal(md('`www.example.com`'), '<p><code>www.example.com</code></p>')
})

test('#7448 ``` 後面同一行就接著寫字：字照樣看得到，寫程式語言的名字照舊不顯示', () => {
  const pre = t => `<pre class="md-code"><code>${t}</code></pre>`
  assert.equal(md('```npm install asn'), pre('npm install asn'))
  assert.equal(md('```請照這段貼上\nnpm i\n```\n好了'), pre('請照這段貼上\nnpm i') + '<p>好了</p>')
  assert.equal(md('```全部重開'), pre('全部重開'))
  assert.equal(md('```reboot'), pre('reboot'))
  assert.equal(md('```js\nlet a\n```'), pre('let a'))
  assert.equal(md('```js title="a.js"\nlet a\n```'), pre('let a'))
  assert.equal(md('```c++ {1,3}\nx\n```'), pre('x'))
  assert.equal(md('```\n```'), pre(''))
})

test('#7448 中文字後面直接接網址，照樣能點；英文字黏著的不算', () => {
  assert.equal(md('請看https://a.example/x。謝謝'), `<p>請看${link('https://a.example/x')}。謝謝</p>`)
  assert.equal(md('網址：https://a.example/x'), `<p>網址：${link('https://a.example/x')}</p>`)
  assert.equal(md('**網址https://a.example/x**'), `<p><strong>網址${link('https://a.example/x')}</strong></p>`)
  assert.ok(!md('xhttps://a.example/x').includes('<a '))
})

test('#7448 方括號後面接一般說明，兩段字都看得到；>_< 這種臉不是引用', () => {
  assert.equal(md('[急件](請今天回)'), '<p>[急件](請今天回)</p>')
  assert.equal(md('[註](見**第三頁**)'), '<p>[註](見<strong>第三頁</strong>)</p>')
  assert.equal(md('[按我](javascript:alert)'), '<p>按我</p>')
  assert.equal(md('[台灣](https://a.example/台灣)'), `<p>${link('https://a.example/台灣', '台灣')}</p>`)
  for (const face of ['>_<', '>.<', '>///<', '> <', '>w<']) assert.equal(md(`${face} 抱歉`), `<p>${face.replace('>', '&gt;').replace('<', '&lt;')} 抱歉</p>`)
  assert.equal(md('> 引用\n>接著'), '<blockquote><p>引用<br>接著</p></blockquote>')
  assert.equal(md('> <b>'), '<blockquote><p>&lt;b&gt;</p></blockquote>')
})
