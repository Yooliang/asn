import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')

test('換帳號畫面認不得時：背景監看寫最後幾行進 ui.log、走既有的通知（不新增種類），同一段只寫一次', () => {
  assert.match(code('launch/term/screen_loop.rs'), /account\.see\(/, '監看要交給換帳號畫面那一份判斷')
  const watch = code('launch/term/account_watch.rs')
  const at = watch.indexOf('other_account_unseen(text)')
  assert.ok(at > 0, '監看要呼叫 other_account_unseen')
  const block = watch.slice(at, at + 1400)
  assert.match(block, /self\.unseen\.insert\(id\.to_string\(\)\)/, '同一段停留只寫一次')
  assert.match(block, /note\(now, &format!\("  \{l\}"\)\)/, '最後幾行逐行寫進紀錄')
  assert.match(block, /auto::push_notice\(auto::Notice \{[^}]*continued: false/, '走既有的換帳號停在選單通知')
  assert.match(block, /self\.unseen\.remove\(id\)/, '畫面不見了就重置')
})
