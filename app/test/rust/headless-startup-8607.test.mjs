import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const src = f => rustProd(fs.readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
const fnBody = (text, head) => { const i = text.indexOf(head); assert.ok(i >= 0, head); return text.slice(i, text.indexOf('\n}\n', i)) }
const acct = fnBody(src('accounts/headless_acct.rs'), 'pub async fn run(')
const joined = acct.match(/tokio::join!\(([^;]*)\);/)[1]

test('沒畫面的橋也自動存 Grok 帳號，跟電腦版同一個迴圈，記錄寫 bridge.log', () => {
  const name = acct.match(/let (\w+) = crate::grok_accounts::auto_loop\(crate::grok_accounts::AUTO_FIRST, crate::grok_accounts::auto_every\(\), [^;]*log\.line\(&l\)\);/)?.[1]
  assert.ok(name)
  assert.match(joined, new RegExp(`\\b${name}\\b`), '建了要真的跑')
  assert.match(src('lib/setup.rs'), /grok_accounts::auto_loop\(grok_accounts::AUTO_FIRST, grok_accounts::auto_every\(\)/)
})

test('沒畫面的橋開機也檢查 Claude 的壓縮窗，做完才查額度', () => {
  const quota = acct.match(/let quota = async move \{([\s\S]*?)\n {4}\};/)[1]
  assert.match(quota, /spawn_blocking\(crate::compact_window::init_on_start\)\.await[\s\S]*claude_quota::run_loop\(/)
  assert.match(quota, /Ok\(line\) => quota_log\.line\(&line\)/)
})

test('夥伴停在哪個畫面、在等本人按，兩版都看得出來', () => {
  for (const f of ['launch/stuck_notice.rs', 'launch/awaiting.rs']) {
    const reads = [...src(f).matchAll(/#\[cfg\(([^\n]*)\)\]\n {4}\{\n/g)].map(m => m[1])
    assert.ok(reads.length >= 2, f)
    assert.ok(reads.every(c => c.includes('term_host') && !c.includes('gui')), `${f}：${reads}`)
  }
})

test('登入檔的盯看與信任資料夾的失敗，沒畫面的橋寫進 bridge.log；收件匣模式也設好', () => {
  const run = fnBody(src('headless.rs'), 'fn run(')
  const inbox = run.indexOf('return run_inbox(')
  for (const m of ['crate::claude_login::set_log_dir(&work_dir)', 'crate::launch::pretrust::set_log_dir(&work_dir)']) {
    const at = run.indexOf(m)
    assert.ok(at >= 0 && at < inbox, m)
  }
  for (const f of ['vendors/claude/claude_login.rs', 'vendors/claude/claude_pretrust.rs', 'lib/relay_cmds.rs']) assert.match(src(f), /work_log::info\(/, f)
})

test('方案變動的那一行跟著共用的帳號回報走', () => {
  assert.match(fnBody(src('accounts/acct_remote/machine.rs'), 'async fn report_live('), /plan_line\(list\)\.into_iter\(\)\.for_each\(log\);/)
})

test('畫面監看啟動時，把卡住計時和寫畫面代號的資料夾都交給那一輪', () => {
  const start = fnBody(src('launch/term/watch.rs'), 'pub fn start_screen_watch(')
  assert.match(start, /let stuck = super::stuck_prompt::StuckWatch::load\(/)
  assert.match(start, /ScreenLoop::new\(cfg!\(headless_term\), Some\([^;]*\bplugin_dir\([^;]*\)\), Some\(stuck\)\);/)
})
