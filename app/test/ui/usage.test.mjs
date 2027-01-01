// 用量分頁（#52）：格式整理、元件接線、Rust 指令註冊，以及「不下載、不啟動外部程式、不碰登入檔」的守門。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rustProd } from '../helpers/rust-source-scan.mjs'
import { fmtCost, createUsageUi, usageView } from '../../ui/lib/account/usage.mjs'
import { formatTokenCount } from '../../ui/lib/usage/usage-format.mjs'

const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#2772 帳號用量頁的 token 數與用量列同一套寫法，缺的欄位照舊當 0', () => {
  const page = usageView({ periods: [{ key: 'today', label: '今天', input: 12_345, output: 250_000, models: [{ model: 'm', input: 250_000_000 }] }] })
  const [today] = page.periods
  assert.equal(today.tokens, formatTokenCount(262_345))
  assert.equal(today.detail, '輸入 1.2 萬、輸出 25 萬、快取寫入 0、快取讀取 0')
  assert.equal(today.models[0].tokens, '2.5 億')
})

test('數字格式：成本', () => {
  assert.equal(fmtCost(0), '$0')
  assert.equal(fmtCost(0.004), '< $0.01')
  assert.equal(fmtCost(12.345), '$12.35')
})

test('畫面資料：沒資料夾、沒記錄、沒價目的模型各有說明；缺欄位不丟錯', () => {
  assert.equal(usageView(null), null)
  assert.match(usageView({ rootsFound: false, periods: [] }).empty, /找不到/)
  assert.match(usageView({ rootsFound: true, periods: [{ key: 'month', messages: 0 }] }).empty, /還沒有/)
  const v = usageView({ rootsFound: true, priceDate: '2026-10-22', unpricedModels: ['claude-x-9'], periods: [{ key: 'today', label: '今天', input: 1000, output: 500, cacheWrite: 0, cacheRead: 2000, messages: 3, costUsd: 0.5, models: [{ model: 'claude-x-9', priced: false, input: 1, messages: 1 }, { model: 'claude-opus-4-5', priced: true, costUsd: 0.5, input: 1, messages: 2 }] }] })
  assert.equal(v.empty, '')
  assert.equal(v.periods[0].tokens, '3,500')
  assert.equal(v.periods[0].cost, '$0.50')
  assert.equal(v.periods[0].models[0].cost, '未列價目')
  assert.match(v.unpriced, /claude-x-9/)
  assert.equal(v.borrowed, '')
  assert.match(v.priceLine, /2026-10-22/)
})

test('比價目表新的模型：說明是用同系列前一版的價格估，金額照樣列', () => {
  const v = usageView({ rootsFound: true, unpricedModels: [], borrowedModels: ['claude-opus-5-9'], periods: [{ key: 'today', messages: 1, costUsd: 20, models: [{ model: 'claude-opus-5-9', priced: true, costUsd: 20, messages: 1 }] }] })
  assert.match(v.borrowed, /同系列前一版的價格估：claude-opus-5-9/)
  assert.equal(v.unpriced, '')
  assert.equal(v.periods[0].models[0].cost, '$20.00')
})

test('createUsageUi：把本機時差傳給 Rust、載入中不重複呼叫、失敗顯示中文訊息', async () => {
  const calls = []
  let fail = false
  let invokeMsg = '壞了'
  const invoke = async (cmd, args) => { calls.push([cmd, args]); if (fail) throw new Error(invokeMsg); return { rootsFound: true, periods: [] } }
  const ui = createUsageUi({ invoke, reactive: o => o, now: () => ({ getTimezoneOffset: () => -480, getHours: () => 9, getMinutes: () => 5 }) })
  const a = ui.refresh(); const b = ui.refresh()
  await Promise.all([a, b])
  assert.deepEqual(calls, [['usage_summary', { tzOffsetMin: -480 }]])
  assert.equal(ui.state.updated, '09:05')
  assert.equal(ui.state.loading, false)
  fail = true
  await ui.refresh()
  assert.equal(ui.state.error, '暫時讀不到用量，稍後再試一次。')
  // Rust 原文（含路徑、系統錯誤）一律不進畫面
  for (const raw of ['壞了', '讀取 C:/Users/x/.claude/projects 失敗：拒絕存取。 (os error 5)', 'tokio task panicked: JoinError::Panic']) {
    invokeMsg = raw
    await ui.refresh()
    assert.equal(ui.state.error, '暫時讀不到用量，稍後再試一次。')
    assert.ok(!ui.state.error.includes(raw), '畫面不顯示 Rust 原文')
  }
})

test('守門：Rust 指令有註冊、前端呼叫的指令名與參數名對得上', () => {
  assert.ok(src('src-tauri/src/lib.rs').includes('usage::usage_summary'), 'lib.rs 沒註冊 usage_summary')
  assert.ok(src('src-tauri/src/lib.rs').includes('mod usage;'))
  assert.ok(src('src-tauri/src/vendors/claude/claude_usage.rs').includes('pub async fn usage_summary(tz_offset_min: i32)'))
  assert.ok(src('ui/lib/core/tauri.mjs').includes("call('usage_summary', { tzOffsetMin"))
  assert.ok(src('ui/lib/account/usage.mjs').includes('api.summary(now().getTimezoneOffset())'))
})

test('守門：用量掃描不啟動外部程式、不連網、不碰登入檔與 ASN 資料', () => {
  const rs = rustProd(src('src-tauri/src/vendors/claude/claude_usage.rs'))
  for (const bad of ['Command::new', 'reqwest', 'std::process', 'NoWindow', '.credentials', '.claude.json', 'claude-accounts', 'npx', 'ccusage']) {
    assert.ok(!rs.includes(bad), `usage.rs 不該出現「${bad}」`)
  }
  assert.ok(!/Command|fetch\(|XMLHttp/.test(src('ui/lib/account/usage.mjs')), 'usage.mjs 不該連網或啟動程式')
})
