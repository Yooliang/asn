import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { rustProd } from '../helpers/rust-source-scan.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const src = rel => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'src-tauri/src', rel), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10))

test('共用判斷：live_process 不用 same_process 的 60 秒規則判活', () => {
  const lp = src('launch/live_process.rs')
  assert.match(lp, /pub\(crate\) fn session_holders\(/)
  assert.doesNotMatch(rustProd(lp), /same_process/)
})

test('開同名夥伴：填的名字一律算新夥伴，不依名字找舊對話（對話編號衝突的情形也就不會發生）', () => {
  const r = rustProd(src('vendors/claude/claude_resume.rs'))
  assert.doesNotMatch(r, /fn find_latest_session|fn apply_resume|fn live_conflict/)
  const local = rustProd(src('launch/local.rs'))
  assert.doesNotMatch(local, /apply_resume|find_latest_session/)
})

test('喚醒與換班接手走共用判斷', () => {
  const po = srcModule('bridge/partner_ops.rs')
  assert.match(po, /live_process::file_holders\(/)
  assert.match(po, /live_process::session_holders\(/)
  assert.doesNotMatch(po, /self\.session_live\(s\) && \(s\.get\("name"\)[^\n]*sessionId/)
  assert.match(po, /這段對話還有另一個視窗/)
})

test('開機自動接回：判活走共用判斷，不再用心跳規則比對 sessionId', () => {
  const ar = src('launch/auto_resume.rs')
  assert.match(ar, /already_live\(/)
  assert.doesNotMatch(ar, /w\.session_id\.as_deref\(\) == session/)
})

test('夥伴操作與命令列呼叫者判活：走共用判斷，不再用 same_process 的 startedAt 規則', () => {
  const po = srcModule('bridge/partner_ops.rs')
  assert.match(po, /live_process::live_claude_pid\(/)
  assert.doesNotMatch(po, /same_process/)
  const caller = rustProd(src('cli/caller.rs'))
  assert.doesNotMatch(caller, /same_process/)
  assert.match(caller, /env\.is_claude/)
  const env = src('cli/env.rs')
  assert.match(env, /live_process::real_is_claude/)
})

test('開新夥伴前先查同名活夥伴：判活走共用判斷，不再比對 startedAt 與程序建立時間', () => {
  const c = rustProd(src('launch/console.rs'))
  assert.doesNotMatch(c, /session_matches_process|SESSION_PROC_|same_process/)
  assert.match(c, /is_claude: &dyn Fn\(u32\) -> bool/)
  assert.match(c, /live_process::real_is_claude/)
})

test('判活：命令列檢查排除 Claude Desktop 與一次性呼叫；錯誤字與程序表只抓一次', () => {
  const lp = rustProd(src('launch/live_process.rs'))
  assert.match(lp, /fn interactive_cmdline\(/)
  assert.match(lp, /"--type="|--type=/)
  assert.match(lp, /anthropicclaude/)
  assert.match(lp, /"-p" \| "--print" \| "--version" \| "-v"/)
  assert.match(lp, /table: &\[super::switch::Proc\]/)
})
