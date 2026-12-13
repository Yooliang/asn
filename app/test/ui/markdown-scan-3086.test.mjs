import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const LIMIT_MS = 200
const fill = unit => unit.repeat(Math.floor(59_000 / unit.length))
const UNCLOSED = {
  斜體星號: fill('*a '),
  斜體底線: fill('_a '),
  粗體: fill('**a '),
  粗斜體: fill('***a '),
  刪除線: fill('~~a '),
  連結沒有右括號: fill('[a]('),
}

for (const [name, src] of Object.entries(UNCLOSED)) {
  test(`#3086 一整段很多找不到結尾的記號，排版不會越長越慢：${name}`, () => {
    const t0 = performance.now()
    const html = renderMarkdown(src)
    const ms = Math.round(performance.now() - t0)
    assert.ok(html.length >= src.length, name)
    assert.ok(ms < LIMIT_MS, `${name} 花了 ${ms} ms`)
  })
}

test('#3086 同一段裡前面的記號找不到結尾，後面成對的照樣排版', () => {
  const same = [
    ['x * a *b*', '<p>x * a <em>b</em></p>'],
    ['*a **b** c', '<p>*a <strong>b</strong> c</p>'],
    ['** a **b**', '<p>** a <strong>b</strong></p>'],
    ['~~ a ~~b~~', '<p>~~ a <del>b</del></p>'],
    ['_ a _c_ d', '<p>_ a <em>c</em> d</p>'],
    ['snake_case _em_', '<p>snake_case <em>em</em></p>'],
    ['*a* *b', '<p><em>a</em> *b</p>'],
    ['[a]( x [b](https://a.tw)', '<p>[a]( x <a href="https://a.tw" rel="noopener noreferrer nofollow">b</a></p>'],
    ['[a](https://a.tw) [b](', '<p><a href="https://a.tw" rel="noopener noreferrer nofollow">a</a> [b](</p>'],
  ]
  for (const [src, want] of same) assert.equal(renderMarkdown(src), want, src)
})
