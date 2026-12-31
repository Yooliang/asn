import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { REPORT_FRESH_MS } from '../../ui/lib/core/freshness.mjs'
import { reportsDue } from '../../ui/lib/core/report-reload.mjs'
import { REPORT_RELOAD_MS, REPORT_RETRY_MS, REPORT_STATUS, STATE, deviceReportStatus, vendorState } from '../../ui/lib/device/device-state.mjs'

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MIN = 60_000
const T0 = Date.parse('2026-12-24T10:00:00Z')
const W = 'bbbbbbbb-0000-4000-8000-000000000002'
const slowMs = Number(read('app/src-tauri/src/mailroom/poll_pace.rs').match(/MAIL_SLOW: Duration = Duration::from_secs\((\d+)\)/)[1]) * 1000
const baseMs = Number(read('app/src-tauri/src/lib/setup.rs').match(/let every = std::time::Duration::from_secs\((\d+)\);\n\s*tauri::async_runtime::spawn\(acct_remote::report_loop\(/)[1]) * 1000

async function openPage({ everyMs, phase, minutes = 60 }) {
  let t = T0
  let reads = 0
  const lag = 5_000
  const sentAt = at => T0 - phase + Math.floor((at - T0 + phase) / (everyMs + lag)) * (everyMs + lag)
  const accounts = [{ vendor: 'claude', email: 'w@b.c', plan: 'pro', current: true }]
  const invoke = async () => { reads++; t += 500; return { asn_online: true, reported_at: new Date(sentAt(t)).toISOString(), accounts } }
  const ui = createAccountsUi({ invoke, reactive: Vue.reactive, sleep: async () => {}, now: () => t, log: () => {} })
  const bad = []
  for (let at = T0; at <= T0 + minutes * MIN; at += 5_000) {
    t = at
    if ((at - T0) % MIN === 0) await ui.retryReports([W])
    const rep = ui.state.reports[W]
    if (deviceReportStatus({ rep, now: t }) !== REPORT_STATUS.OK || vendorState({ rep, accounts: rep.accounts, now: t }).state !== STATE.LOGGED_IN) bad.push((t - T0) / MIN)
  }
  return { bad, reads }
}

test('#6956 設備頁開著：別台放慢到十分鐘回報一次，不管幾點對上，畫面都不會變成「正在讀取」或「沒回報」', async () => {
  assert.equal(slowMs, 10 * MIN)
  for (let phase = 0; phase < slowMs; phase += 20_000) {
    const { bad } = await openPage({ everyMs: slowMs, phase })
    assert.deepEqual(bad, [], `錯開 ${phase / 1000} 秒`)
  }
})

test('#6956 別台照五分鐘回報時，讀的次數跟以前一樣，不會因此多讀', async () => {
  for (let phase = 0; phase < baseMs; phase += 50_000) {
    const { bad, reads } = await openPage({ everyMs: baseMs, phase })
    assert.deepEqual([bad, reads], [[], 60 * MIN / (REPORT_RELOAD_MS + REPORT_RETRY_MS) + 1], `錯開 ${phase / 1000} 秒`)
  }
})

test('#6956 快要過期才提早讀；已經過期的照舊五分鐘一次，不會每分鐘打', () => {
  const due = (age, readAgo) => reportsDue({ nodes: [W], now: T0, reports: { [W]: { error: '', reportedAt: new Date(T0 - age).toISOString(), readAt: T0 - readAgo } } }).length === 1
  assert.equal(due(REPORT_FRESH_MS - 3 * REPORT_RETRY_MS, MIN), false)
  assert.equal(due(REPORT_FRESH_MS - REPORT_RETRY_MS, MIN), true)
  assert.equal(due(REPORT_FRESH_MS + MIN, MIN), false)
  assert.equal(due(REPORT_FRESH_MS + MIN, REPORT_RELOAD_MS), true)
})

test('#6956 放慢後的間隔比「太久沒回報」的門檻短，畫面與後台都留得下一次重試', () => {
  assert.ok(slowMs + baseMs <= REPORT_FRESH_MS)
  const sql = read('supabase/migrations/20261224100000_quota_rule_align.sql')
  const limits = [...sql.matchAll(/(?:updated_at|reported_at'\)::timestamptz) > now\(\) - interval '(\d+) minutes'/g)].map(m => Number(m[1]) * MIN)
  assert.equal(limits.length, 2)
  for (const ms of limits) assert.ok(slowMs + baseMs <= ms)
})

test('#6956 放慢時仍照五分鐘看登入有沒有失效，跟回報走同一支判斷；沒畫面的橋也是（#8607）', () => {
  const src = read('app/src-tauri/src/accounts/acct_remote/machine.rs')
  const body = head => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf('\n}\n', i)) }
  assert.match(body('async fn login_failed_now('), /login_watch::tick_real\([\s\S]*claude_screen_says_login\(\)/)
  assert.match(body('async fn login_turned('), /LOGIN_FAILED_TOLD\.differs\(login_failed_now\(/)
  assert.match(body('async fn report_live('), /let login_failed = login_failed_now\([\s\S]*let sending = report_machine\([^\n]*login_failed,[^\n]*\n\s*LOGIN_FAILED_TOLD\.send\(login_failed, sending\)\.await/)
  assert.match(body('pub async fn report_here('), /accounts_here\(log\)\.await\?[\s\S]*report_live\(/)
  assert.match(body('pub async fn login_turned_here('), /accounts_here\(log\)\.await[\s\S]*login_turned\(/)
  for (const f of ['lib/relay_cmds.rs', 'accounts/headless_acct.rs']) {
    const caller = read(`app/src-tauri/src/${f}`)
    assert.match(caller, /acct_remote::report_here\(/, f)
    assert.match(caller, /acct_remote::login_turned_here\(/, f)
  }
  const fresh = Number(read('app/src-tauri/src/accounts/login_watch.rs').match(/VERDICT_FRESH_MS: i64 = (\d+) \* 60_000/)[1]) * MIN
  assert.ok(baseMs < fresh, '從手機要求重新登入時，這台的判定還算新')
})
