// 每次啟動都寫的 log 不記完整路徑（#2832）的接線守門：
//   · 收件匣模式啟動那一行（headless.rs 的 run_inbox）只走 inbox_start_line，函式不收路徑，run_inbox 裡也沒有另外把路徑放進 log；
//   · 夥伴啟動的兩行（acp.rs：動態開新夥伴、開機建回）正式程式碼裡不再把工作資料夾（cwd）放進 log 字串。
// 行為本身在 Rust 端測：headless.rs 的 mod tests、bridge/engines/partner_queue/tests/roster_read.rs 檔尾兩支。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')   // 整行註解（含文件註解）不算
// 一個 fn 的本體：從宣告到下一個行首 `}`（這幾支都是頂層函式，結尾的大括號在行首）
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('收件匣模式啟動那一行：run_inbox 只走 inbox_start_line，沒有另外把收件匣路徑放進 log；函式不收路徑', () => {
  const src = code(read('headless.rs').split('#[cfg(test)]')[0])
  const run = fnBody(src, 'fn run_inbox(')
  assert.match(run, /log\.line\(&inbox_start_line\(node, &cfg\.name, store\.len\(\)\)\)/, '啟動那一行走 inbox_start_line')
  const logCalls = run.split('\n').filter(l => /log\.line\(/.test(l))
  assert.ok(logCalls.length >= 2, '前提：run_inbox 裡有幾行 log.line')
  for (const l of logCalls) assert.doesNotMatch(l, /\.display\(\)|cfg\.dir|inbox=/, `log.line 不放收件匣路徑：${l.trim()}`)
  const head = src.slice(src.indexOf('fn inbox_start_line('), src.indexOf('{', src.indexOf('fn inbox_start_line(')))
  assert.doesNotMatch(head, /Path|PathBuf/, 'inbox_start_line 不收路徑型別的參數')
})

test('夥伴啟動的兩行 log（acp.rs）：動態開新夥伴、開機建回，都不把工作資料夾放進字串', () => {
  const src = code(read('bridge/engines/acp.rs').split('#[cfg(test)]\nmod roster_session_tests')[0])
  // add_partner 前段「工作資料夾建不起來」的失敗訊息本來就帶路徑（失敗才寫、除錯要用原文，#2832 決定不動），所以只看啟動那一行
  const dyn = src.split('\n').filter(l => l.includes('動態啟動工作者'))
  assert.equal(dyn.length, 1, '前提：動態啟動那一行只有一處')
  assert.doesNotMatch(dyn[0], /cwd|\.display\(\)/, '動態啟動那一行不帶工作資料夾')
  const boot = src.slice(src.indexOf('工作者 {} 啟動（protocol='), src.indexOf('self.ctx.log(line)'))
  assert.match(boot, /啟動（protocol=\{\} 權限/, '前提：找得到開機建回那一行')
  assert.doesNotMatch(boot, /cwd|\.display\(\)/, '開機建回那一行不帶工作資料夾')
})
