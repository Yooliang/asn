// 無視窗橋要回報「使用中的 Claude 帳號」（#2856）的接線守門：一般模式（run）與收件匣模式（run_inbox）都得啟動 headless_acct::run。
// 沒接上時，桌面版看這台夥伴的額度列只能寫「帳號不明」。迴圈本身不結束，測不到它送了什麼，所以讀原始碼守接線；
// 讀帳號、組內容、讀不到的記錄由 accounts/headless_acct.rs 的 mod tests 用真的 .claude.json 格式守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('無視窗橋兩種模式都啟動帳號回報迴圈，並寫進 bridge.log', () => {
  const src = code(read('headless.rs').split('#[cfg(test)]')[0])
  for (const head of ['fn run(', 'fn run_inbox(']) {
    const body = fnBody(src, head)
    assert.match(body, /crate::headless_acct::run\(/, `${head} 啟動 headless_acct::run`)
    assert.match(body, /bridge\.log/, `${head} 的記錄寫 bridge.log`)
  }
})

test('帳號回報走電腦版同一條出口，不另寫送出、不開權杖檔', () => {
  const src = code(read('accounts/headless_acct.rs').split('#[cfg(test)]')[0])
  assert.match(src, /crate::acct_remote::report\(/, '送出走 acct_remote::report')
  assert.match(src, /crate::acct_remote::ReportLog/, '失敗記錄走 ReportLog')
  assert.match(src, /claude_login::read_login/, '讀帳號走 claude_login')
  assert.doesNotMatch(src, /credentials|accessToken|refreshToken|read_cred|local_list/, '不碰權杖檔與帳號庫')
})

test('唯一出口表登記了「讀這台使用中的 Claude 帳號」', () => {
  assert.match(read('../../../docs/唯一出口.md'), /headless_acct\.rs/)
})
