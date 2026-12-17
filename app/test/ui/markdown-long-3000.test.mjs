// 很長的內容不讓畫面卡住（#3000）：聊天訊息與文件預覽同一套渲染。太多就退回純文字；改寫過的切段規則顯示結果照舊。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const gap = n => ' '.repeat(n)
const RUNS = 5
const SHRINK = 4
const MAX_RATIO = 8
const SLACK_MS = 10
let seq = 0

export const bestMs = (run, make, n) => {
  let best = Infinity
  for (let i = 0; i < RUNS; i++) {
    const src = `${make(n)}${++seq}`
    const t0 = performance.now()
    run(src)
    best = Math.min(best, performance.now() - t0)
  }
  return best
}

export const growth = (run, make, n) => {
  const small = bestMs(run, make, Math.round(n / SHRINK))
  const big = bestMs(run, make, n)
  return { small, big, ok: big <= MAX_RATIO * small + SLACK_MS }
}

const assertLinear = (name, run, make, n) => {
  const g = growth(run, make, n)
  assert.ok(g.ok, `${name}：長度變 ${SHRINK} 倍，時間從 ${g.small.toFixed(2)} ms 變成 ${g.big.toFixed(2)} ms（線性約 ${SHRINK} 倍，平方約 ${SHRINK * SHRINK} 倍）`)
}

const MAX_PLAIN_RATIO = 20

const assertNearPlain = (name, run, make, plain, n) => {
  const odd = bestMs(run, make, n)
  const base = bestMs(run, plain, n)
  assert.ok(odd <= MAX_PLAIN_RATIO * base + SLACK_MS, `${name}：同樣長度，花了 ${odd.toFixed(2)} ms，一般文字只要 ${base.toFixed(2)} ms（超過 ${MAX_PLAIN_RATIO} 倍）`)
}

const LONG = {
  標題: [renderDocument, n => `# a${gap(n)}b`, 100_000],
  段落: [renderDocument, n => `a${gap(n)}b`, 150_000],
  表格分隔列: [renderDocument, n => `x|y\n${gap(n)}-x`, 100_000],
  程式碼區塊開頭: [renderMarkdown, n => `${'~'.repeat(n)}\``, 4000],
  項目清單: [renderDocument, n => `-${gap(n)}${String.fromCharCode(0x2028)}b`, 130_000],
  編號清單: [renderDocument, n => `1.${gap(n)}${String.fromCharCode(0x2028)}b`, 130_000],
  連結: [renderMarkdown, n => `${'['.repeat(n)}](${gap(3000)}x`, 800],
}

for (const [name, [render, make, n]] of Object.entries(LONG)) {
  test(`很長的內容排版時間不隨長度暴增：${name}`, () => {
    assert.ok(render(make(n)).length > 0)
    assertLinear(name, render, make, n)
  })
}

test('時間判斷本身：線性放行、機器慢一倍與偶爾被打斷放行、平方成長擋下；與一般文字比的也一樣', () => {
  const spin = ms => { const end = performance.now() + ms; while (performance.now() < end) Math.sqrt(2) }
  const linear = factor => src => spin(factor * src.length / 1000)
  const make = n => 'x'.repeat(n)
  assert.ok(growth(linear(1), make, 20_000).ok)
  assert.ok(growth(linear(2), make, 20_000).ok, '機器慢一倍')
  let calls = 0
  const noisy = src => { spin(src.length / 1000); if (++calls % 3 === 0) spin(40) }
  assert.ok(growth(noisy, make, 20_000).ok, '偶爾被別的程式打斷')
  const quadratic = src => spin(src.length * src.length / 5_000_000)
  assert.equal(growth(quadratic, make, 20_000).ok, false)
  assert.equal(growth(src => spin(2 * src.length * src.length / 5_000_000), make, 20_000).ok, false, '機器慢一倍的平方照樣擋')
  const slow = src => spin((src.startsWith('[') ? 100 : 1) * src.length / 10_000)
  assert.throws(() => assertNearPlain('x', slow, n => '['.repeat(n), n => 'x'.repeat(n), 20_000), /超過 20 倍/)
  const alike = src => spin(2 * src.length / 10_000)
  assertNearPlain('x', alike, n => '['.repeat(n), n => 'x'.repeat(n), 20_000)
})

test('#3964 找不到結尾的「[」不再每個都掃 4000 字，顯示照舊', () => {
  const src = '[a '.repeat(19_999)
  assert.equal(renderMarkdown(src), `<p>${src.trimEnd()}</p>`)
  assertLinear('找不到結尾的「[」', renderMarkdown, n => '[a '.repeat(n), 19_999)
  assertNearPlain('找不到結尾的「[」', renderMarkdown, n => '[a '.repeat(n), n => 'xa '.repeat(n), 19_999)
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
