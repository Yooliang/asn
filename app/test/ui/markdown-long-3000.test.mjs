// 很長的內容不讓畫面卡住（#3000）：聊天訊息與文件預覽同一套渲染。太多就退回純文字；改寫過的切段規則顯示結果照舊。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const gap = n => ' '.repeat(n)
const SHRINK = 4
const MAX_RATIO = 8
const SLACK_CHARS = 2000
let seq = 0

export const workOf = (run, src) => {
  const exec = RegExp.prototype.exec
  let chars = 0
  let calls = 0
  RegExp.prototype.exec = function (str) { calls++; chars += String(str).length; return exec.call(this, str) }
  try { run(`${src}${++seq}`) } finally { RegExp.prototype.exec = exec }
  return chars + calls
}

export const growth = (run, make, n, maxRatio = MAX_RATIO) => {
  const small = workOf(run, make(Math.round(n / SHRINK)))
  const big = workOf(run, make(n))
  return { small, big, ok: big <= maxRatio * small + SLACK_CHARS }
}

const assertLinear = (name, run, make, n, maxRatio = MAX_RATIO) => {
  const g = growth(run, make, n, maxRatio)
  assert.ok(g.ok, `${name}：長度變 ${SHRINK} 倍，正規表示式掃過的字數從 ${g.small} 變成 ${g.big}（線性約 ${SHRINK} 倍，平方約 ${SHRINK * SHRINK} 倍）`)
}

const LONG = {
  標題: [renderDocument, n => `# a${gap(n)}b`, 100_000],
  段落: [renderDocument, n => `a${gap(n)}b`, 150_000],
  表格分隔列: [renderDocument, n => `x|y\n${gap(n)}-x`, 100_000],
  程式碼區塊開頭: [renderMarkdown, n => `${'~'.repeat(n)}\``, 4000, 20],
  項目清單: [renderDocument, n => `-${gap(n)}${String.fromCharCode(0x2028)}b`, 130_000],
  編號清單: [renderDocument, n => `1.${gap(n)}${String.fromCharCode(0x2028)}b`, 130_000],
  連結: [renderMarkdown, n => `${'['.repeat(n)}](${gap(3000)}x`, 800],
}

for (const [name, [render, make, n, maxRatio]] of Object.entries(LONG)) {
  test(`很長的內容排版的工作量不隨長度暴增：${name}`, () => {
    assert.ok(render(make(n)).length > 0)
    assertLinear(name, render, make, n, maxRatio)
  })
}

test('工作量判斷本身：線性放行、平方擋下、與機器快慢無關（同樣輸入數字每次一樣）', () => {
  const make = n => 'x'.repeat(n)
  const linear = src => { /x/.exec(src) }
  const quadratic = src => { for (let i = 0; i < src.length; i += 10) /y/.exec(src.slice(i)) }
  assert.ok(growth(linear, make, 20_000).ok)
  assert.equal(growth(quadratic, make, 20_000).ok, false)
  assert.ok(Math.abs(workOf(quadratic, make(5000)) - workOf(quadratic, make(5000))) <= 10, '同樣輸入同樣工作量')
  const noisy = src => { linear(src); const end = performance.now() + 30; while (performance.now() < end) Math.sqrt(2) }
  assert.ok(growth(noisy, make, 20_000).ok, '被打斷或機器慢不影響，因為不量時間')
  const exec = RegExp.prototype.exec
  assert.throws(() => workOf(() => { throw new Error('x') }, 'a'), /x/)
  assert.equal(RegExp.prototype.exec, exec, '量完一定還原 exec')
})

test('#3964 找不到結尾的「[」不再每個都掃 4000 字，顯示照舊', () => {
  const src = '[a '.repeat(19_999)
  assert.equal(renderMarkdown(src), `<p>${src.trimEnd()}</p>`)
  assert.equal(linkTries(() => renderMarkdown(`${src}!`)).tries, 0, '找不到「]」就不該試連結')
  assert.match(renderMarkdown('[a [甲](https://a.tw)'), /<a href="https:\/\/a\.tw"/)
})

const linkTries = render => {
  const exec = RegExp.prototype.exec
  let tries = 0
  RegExp.prototype.exec = function (str) {
    if (this.source.startsWith('^\\[((?:')) tries++
    return exec.call(this, str)
  }
  try { return { html: render(), tries } } finally { RegExp.prototype.exec = exec }
}

test('#4162 後面沒有「)」的「[文字](」不再每個都試連結，顯示照舊', () => {
  const src = '[a]('.repeat(14_800)
  const none = linkTries(() => renderMarkdown(src))
  assert.equal(none.html, `<p>${src}</p>`)
  assert.equal(none.tries, 0)
  const far = linkTries(() => renderMarkdown(`${src}${' '.repeat(4000)})`))
  assert.ok(far.tries < 2000, `試了 ${far.tries} 次`)
  const near = linkTries(() => renderMarkdown('[a]( x [甲](https://a.tw)'))
  assert.match(near.html, /<p>\[a\]\( x <a href="https:\/\/a\.tw" rel="noopener noreferrer nofollow">甲<\/a><\/p>/)
  assert.ok(near.tries > 0)
})

test('#3964「]」在近處但後面不是「(」時不再每個「[」都試連結，顯示照舊', () => {
  const src = `${'[a '.repeat(1000)}] ) `.repeat(19)
  const got = linkTries(() => renderMarkdown(src))
  assert.equal(got.html, `<p>${src.trimEnd()}</p>`)
  assert.equal(got.tries, 0)
  assert.equal(renderMarkdown('[甲\\]乙](https://a.tw)'), '<p><a href="https://a.tw" rel="noopener noreferrer nofollow">甲]乙</a></p>')
  assert.equal(renderMarkdown('[甲\\\\](https://a.tw)'), '<p><a href="https://a.tw" rel="noopener noreferrer nofollow">甲\\</a></p>')
  assert.match(renderMarkdown('[a ] ) [甲](https://a.tw)'), /<a href="https:\/\/a\.tw"/)
})

const table = (cols, rows) => `${'a|'.repeat(cols)}\n${'-|'.repeat(cols)}\n${'|\n'.repeat(rows)}`

test('表格格數太多就整則原樣顯示；上限內照樣是表格，前一則超過不影響下一則', () => {
  for (const render of [renderMarkdown, renderDocument]) {
    assert.ok(!render(table(100, 300)).includes('<table'), render.name)
    assert.ok(render(table(10, 300)).includes('<table'), render.name)
  }
})

test('文件排版超過時間上限就整份原樣顯示，之後照常排版', () => {
  const src = '# 標題\n\n**粗體**'
  assert.equal(renderDocument(src, -1), '# 標題<br><br>**粗體**')
  assert.match(renderMarkdown('# 期限過了的聊天'), /<h1>期限過了的聊天<\/h1>/)   // 文件的期限不能留到聊天訊息上
  assert.match(renderDocument(src), /<h1>標題<\/h1>/)
  assert.match(renderMarkdown(`${src}\n\n聊天`), /<h1>標題<\/h1>/)
})

test('切段規則改寫後顯示結果照舊', () => {
  const a = (url, text) => `<a href="${url}" rel="noopener noreferrer nofollow">${text}</a>`
  const same = [
    ['# 標題 ##', '<h1>標題</h1>'], ['# a#', '<h1>a#</h1>'], ['#  ##', '<h1>##</h1>'], ['## a # #', '<h2>a #</h2>'],
    ['~~~ js\nx\n~~~', '<pre class="md-code"><code>x</code></pre>'], ['```a`b', '<p>```a`b</p>'],
    ['[甲]( https://a.tw "t")', `<p>${a('https://a.tw', '甲')}</p>`], ['[甲]( "t")', '<p>甲</p>'], ['[甲](https://a.tw/(b)', `<p>${a('https://a.tw/(b', '甲')}</p>`],
  ]
  for (const [src, want] of same) assert.equal(renderMarkdown(src), want, src)
  assert.match(renderMarkdown('a|b\n  | :-- | --: |  \n1|2'), /<th class="al-l">a<\/th><th class="al-r">b<\/th>/)
})

test('#3086 找不到結尾的強調記號不再每個都掃到段尾，顯示照舊', () => {
  for (const [mark, n] of [['*a ', 19_999], ['**a ', 14_999], ['~~a ', 14_999], ['_a ', 19_999]]) {
    const src = mark.repeat(n)
    assert.equal(renderMarkdown(src), `<p>${src.trimEnd()}</p>`)
    assertLinear(`強調記號 ${mark.trim()}`, renderMarkdown, k => mark.repeat(k), n)
  }
  assert.equal(renderMarkdown(`${'*a '.repeat(50)}**b** ~~c~~`), `<p>${'*a '.repeat(50)}<strong>b</strong> <del>c</del></p>`)
})
