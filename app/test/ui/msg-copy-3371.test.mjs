import test from 'node:test'
import assert from 'node:assert/strict'
import { COPIED_TEXT, COPY_FAILED_TEXT, codeOf, copyOut, withCodeCopy } from '../../ui/lib/chat/copy-actions.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const BLOCKS = '先跑：\n\n```bash\ncd app\n```\n\n再跑 `inline`：\n\n```\n<b>x</b></code></pre>\n```'

test('#3371 每個程式碼區塊各包一層、各一顆複製鈕；行內程式碼不加', () => {
  const html = withCodeCopy(renderMarkdown(BLOCKS))
  assert.equal((html.match(/<div class="md-pre"><button type="button" class="md-copy"/g) || []).length, 2)
  assert.equal((html.match(/<\/code><\/pre><\/div>/g) || []).length, 2)
  assert.ok(html.includes('<code>inline</code>'), html)
  assert.ok(!html.includes('<b>x</b>'), '區塊裡的標籤仍是跳脫過的字')
})

test('#3371 沒有程式碼區塊的訊息原樣不動', () => {
  const html = renderMarkdown('只有一般文字和 `行內`')
  assert.equal(withCodeCopy(html), html)
})

test('#3371 只有按在複製鈕上才取那一塊的文字', () => {
  const pre = { textContent: 'cd app' }
  const button = { nextElementSibling: pre }
  assert.equal(codeOf({ closest: sel => (sel === '.md-copy' ? button : null) }), 'cd app')
  assert.equal(codeOf({ closest: () => null }), null)
  assert.equal(codeOf(undefined), null)
})

test('#3371 複製成功說「已複製」；失敗要講並留記錄，不能沒反應', async () => {
  const seen = []
  const result = (kind, text) => seen.push([kind, text])
  const written = []
  assert.equal(await copyOut('甲', { copy: async t => written.push(t), result }), true)
  const logs = []
  assert.equal(await copyOut('乙', { copy: async () => { throw new Error('denied') }, result, log: (...a) => logs.push(a) }), false)
  assert.deepEqual(written, ['甲'])
  assert.deepEqual(seen, [['ok', COPIED_TEXT], ['fail', COPY_FAILED_TEXT]])
  assert.equal(logs.length, 1)
})
