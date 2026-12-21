import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')

test('#2647 Windows 無視窗版的 DPAPI 失敗記錄不碰只在 gui 才有的 ui_log', () => {
  const store = code(read('accounts/auth/token_store.rs'))
  const i = store.indexOf('fn dpapi_log(')
  assert.ok(i >= 0, '找得到 dpapi_log')
  const body = store.slice(i, store.indexOf('\n}\n', i))
  assert.doesNotMatch(body, /crate::ui_log/, 'dpapi_log 不直接呼叫 ui_log')
  assert.match(body, /crate::auth_notice::append_line\(/, 'dpapi_log 走 auth_notice 的 append_line')
  const notice = code(read('accounts/auth_notice.rs'))
  assert.equal((notice.match(/pub\(crate\) fn append_line\(/g) || []).length, 2, 'append_line 兩種建置都開給 crate 內呼叫')
  assert.match(notice, /#\[cfg\(feature = "gui"\)\]\npub\(crate\) fn append_line/, '有 gui 的 append_line 在 gui 條件下')
  assert.match(notice, /#\[cfg\(not\(feature = "gui"\)\)\]\npub\(crate\) fn append_line/, '無 gui 的 append_line 在無 gui 條件下')
})
