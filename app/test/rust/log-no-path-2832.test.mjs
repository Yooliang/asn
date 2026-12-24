// 收件匣模式啟動那一行不記完整路徑（#2832）的接線守門：headless.rs 的 run_inbox 只走 inbox_start_line，函式不收路徑，
// run_inbox 裡也沒有另外把路徑放進 log。run_inbox 要等停止訊號才會結束，測不到它寫了什麼，所以只能讀原始碼守接線。
// 夥伴啟動兩行（acp.rs）不在這裡：行為由 bridge/engines/partner_queue/tests/roster_read.rs 檔尾兩支掛真引擎的測試守；
// inbox_start_line 的輸出由 headless.rs 的 mod tests 守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')   // 整行註解（含文件註解）不算
// 一個 fn 的本體：從宣告到下一個行首 `}`（頂層函式，結尾的大括號在行首）
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('收件匣模式啟動那一行：run_inbox 只走 inbox_start_line，沒有另外把收件匣路徑放進 log；函式不收路徑', () => {
  const src = code(rustProd(read('headless.rs')))
  const run = fnBody(src, 'fn run_inbox(')
  assert.match(run, /log\.line\(&inbox_start_line\(node, &cfg\.name, store\.len\(\)\)\)/, '啟動那一行走 inbox_start_line')
  const logCalls = run.split('\n').filter(l => /log\.line\(/.test(l))
  assert.ok(logCalls.length >= 2, '前提：run_inbox 裡有幾行 log.line')
  for (const l of logCalls) assert.doesNotMatch(l, /\.display\(\)|cfg\.dir|inbox=/, `log.line 不放收件匣路徑：${l.trim()}`)
  const head = src.slice(src.indexOf('fn inbox_start_line('), src.indexOf('{', src.indexOf('fn inbox_start_line(')))
  assert.doesNotMatch(head, /Path|PathBuf/, 'inbox_start_line 不收路徑型別的參數')
})
