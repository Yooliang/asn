// 無視窗橋要回報「使用中的 Claude 帳號」（#2856）的接線守門：一般模式（run）與收件匣模式（run_inbox）都得啟動 headless_acct::run。
// 沒接上時，桌面版看這台夥伴的額度列只能寫「帳號不明」。迴圈本身不結束，測不到它送了什麼，所以讀原始碼守接線；
// 讀帳號、組內容、讀不到的記錄由 accounts/headless_acct.rs 的 mod tests 用真的 .claude.json 格式守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const code = text => text.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
const fnBody = (text, head) => {
  const i = text.indexOf(head)
  assert.ok(i >= 0, `找得到 ${head}`)
  return text.slice(i, text.indexOf('\n}\n', i))
}

test('無視窗橋兩種模式都啟動帳號回報迴圈，並寫進 bridge.log', () => {
  const src = code(rustProd(read('headless.rs')))
  for (const head of ['fn run(', 'fn run_inbox(']) {
    const body = fnBody(src, head)
    assert.match(body, /crate::headless_acct::run\(/, `${head} 啟動 headless_acct::run`)
    assert.match(body, /bridge\.log/, `${head} 的記錄寫 bridge.log`)
  }
})

test('#6956 無視窗橋也盯登入檔，回報內容跟電腦版同一份（Codex、Grok 一起帶）', () => {
  const src = code(rustProd(read('accounts/headless_acct.rs')))
  assert.match(fnBody(src, 'pub async fn run('), /claude_login::spawn_watch\(/, '登入或登出當下就叫醒回報')
  const same = /acct_remote::report_here\(/
  assert.match(fnBody(src, 'async fn report_once('), same)
  assert.match(fnBody(src, 'async fn report_loop('), /\breport_once\(/)
  assert.match(fnBody(code(read('lib/relay_cmds.rs')), 'async fn report_accounts('), same, '電腦版走同一支')
  const shared = fnBody(code(rustProd(read('accounts/acct_remote/machine.rs'))), 'async fn report_machine(')
  assert.match(shared, /vendor_rows::all\(/)
  const all = fnBody(code(rustProd(read('vendors/report_rows.rs'))), 'pub fn all(')
  for (const vendor of ['claude', 'codex', 'grok', 'gemini']) assert.match(all, new RegExp(`\\b${vendor}_report::\\w+\\(`), vendor)
})

test('#8607 無視窗橋也跑各家額度的讀取迴圈，跟電腦版同一支', () => {
  const body = fnBody(code(rustProd(read('accounts/headless_acct.rs'))), 'pub async fn run(')
  const readers = body.match(/let (\w+) = crate::quota_readers::run_loop\(/)
  assert.ok(readers)
  assert.match(body, new RegExp(`tokio::join!\\([^\\n]*\\b${readers[1]}\\b`), '建了要真的跑')
  assert.match(code(read('lib/setup.rs')), /quota_readers::run_loop\(/)
})

test('#8607 登入失效的記錄與馬上重報不分有沒有畫面', () => {
  const guiOnly = /#\[cfg\([^\n]*"gui"[^\n]*\]\s*(?:if [^\n]*\s*)?crate::login_watch::/
  for (const f of ['bridge/core/quota.rs', 'bridge/core/tick_ops.rs']) assert.doesNotMatch(code(read(f)), guiOnly, f)
  assert.match(fnBody(code(read('bridge/core/quota.rs')).replace(/^ {4}/gm, ''), 'fn default_wake_report('), /cfg!\(not\(test\)\)\.then\([^\n]*claude_login::wake_report\)/)
  assert.doesNotMatch(read('lib.rs'), /login_watch\.rs"\] #\[cfg\(feature = "gui"\)\]/)
})
