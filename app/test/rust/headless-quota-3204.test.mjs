import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n')
const code = fs.readFileSync(path.join(SRC, 'accounts/headless_acct.rs'), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')
const shared = read('accounts/acct_remote/machine.rs')

test('無視窗版開額度迴圈，並把額度窗與失敗原因帶進帳號回報（asn#3204）', () => {
  assert.match(code, /claude_quota::run_loop\(crate::claude_accounts::claude_home\(\)/)
  assert.match(code, /tokio::join!\([^;]*\bquota\b[^;]*\)/, '額度迴圈要跟著一起跑')
  assert.match(code, /acct_remote::report_here\(/)
  assert.match(shared, /vendor_rows::all\(/)
  assert.match(read('vendors/report_rows.rs'), /report_rows\(list, &claude_report::Told::live\(/, '回報要帶額度窗與失敗原因，不是空的')
  const claude = read('vendors/claude/claude_report.rs')
  assert.match(claude, /windows: crate::claude_quota::report_windows\(/)
  assert.match(claude, /fail: crate::claude_quota::report_fail\(/)
})
