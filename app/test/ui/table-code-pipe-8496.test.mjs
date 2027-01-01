import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown as md } from '../../ui/lib/chat/markdown.mjs'

const codeCells = html => [...html.matchAll(/<td[^>]*><code>(.*?)<\/code><\/td>/g)].map(m => m[1])

test('#8496 表格裡反引號中的「\\|」顯示成「|」，不分欄', () => {
  const t = md('| 指令 | 說明 |\n|---|---|\n| `grep a \\| wc -l` | 數行 |\n| `a\\|b` | 管線 |')
  assert.deepEqual(codeCells(t), ['grep a | wc -l', 'a|b'])
  assert.equal((t.match(/<td/g) || []).length, 4)
  assert.deepEqual(codeCells(renderDocument('| 指令 | 說明 |\n|---|---|\n| `a \\| b` | 管線 |')), ['a | b'])
})

test('#8496 沒有分隔列的表格一樣；半形表格裡的全形「｜」不是分欄，照原樣', () => {
  assert.deepEqual(codeCells(md('指令｜說明\n`a \\| b`｜管線\n`c`｜其他')), ['a | b', 'c'])
  assert.deepEqual(codeCells(md('| 指令 | 說明 |\n|---|---|\n| `a \\｜ b` | 全形 |')), ['a \\｜ b'])
})

test('#8496 不是表格時照原樣：反引號裡的「\\|」留著，反引號外面照舊是跳脫', () => {
  assert.equal(md('`grep a \\| wc -l`'), '<p><code>grep a \\| wc -l</code></p>')
  assert.equal(md('a \\| b\nc \\| d'), '<p>a | b<br>c | d</p>')
  assert.deepEqual(codeCells(md('| 指令 | 說明 |\n|---|---|\n| `a \\\\| b` | 字面 |')), ['a \\| b'])
})
