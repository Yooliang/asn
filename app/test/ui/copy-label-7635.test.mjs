import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { withCodeCopy } from '../../ui/lib/chat/copy-actions.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const lines = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8').split('\n')
const rules = selector => lines.filter(l => l.startsWith(`${selector}{`)).join('\n')

test('選取含程式碼框的訊息再複製，不會帶到「複製」那顆按鈕的字；程式碼本身選得到', () => {
  assert.match(withCodeCopy(renderMarkdown('```\na\n```')), /class="md-copy"/)
  assert.match(rules('.msgs'), /[;{]user-select:text;-webkit-user-select:text/)
  assert.match(rules('.md-copy'), /[;{]user-select:none;-webkit-user-select:none/)
  assert.doesNotMatch(rules('.m-body.md-on pre.md-code'), /user-select/)
})
