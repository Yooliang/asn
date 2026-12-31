// #2728 琥珀色的壓縮次數與手機抽屜「請交接」那一行的亮起規則：與 Rust 自動交接（bridge/compact/gauge.rs 的 call_ready）同一個判斷。
//   有用量讀數：輪數（已壓縮次數＋1）≥ N 而且用量 ≥ 80% 才亮；沒有讀數：只看已壓縮次數 ≥ N。用量低、輪數到了不亮（以前會亮，讓人白交接一次）。
// 每條都是「拿掉實作就紅」；與 Rust 的對齊（80 這個數字、兩個分支）在 usage-model-2708.test.mjs 讀 Rust 原始碼確認，這裡再鎖「電腦端送的鍵名」與畫面讀的鍵名是同一個。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { compactRound, isCompactHot, usageView } from '../../ui/lib/usage/usage-model.mjs'
import { CONTEXT_WARN_PCT } from '../../ui/lib/account/context-usage.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const hotAt = (pct, compact, limit, o = {}) => usageView(F({ contextPct: pct }, U({ compact, compactLimit: limit })), o).compact.hot

const T = CONTEXT_WARN_PCT   // 門檻（以下的 T、T-1 都是這個數字，不寫死）

test('門檻常數是 80（對應 Rust 的 CONTEXT_CALL_PCT）', () => {
  assert.equal(CONTEXT_WARN_PCT, 80)
})

test('有用量讀數：輪數 ≥ N 而且用量 ≥ 門檻才亮；用量差一不亮、剛好與 100 亮；用量低輪數到了也不亮；輪數差一不亮', () => {
  for (const N of [2, 3, 4, 10]) {
    const atRound = N - 1   // 已壓縮 N-1 次＝第 N 輪
    assert.equal(compactRound(atRound), N)
    assert.equal(isCompactHot(atRound, N, T), true, `N=${N}：第 N 輪、用量剛好 ${T} 要亮`)
    assert.equal(isCompactHot(atRound, N, 100), true, `N=${N}：用量 100 要亮`)
    assert.equal(isCompactHot(atRound, N, T - 1), false, `N=${N}：用量 ${T - 1} 差一點，不亮`)
    assert.equal(isCompactHot(atRound, N, 50), false, `N=${N}：輪數已到但用量只有 50，不亮（先前會亮）`)
    assert.equal(isCompactHot(atRound, N, 0), false, `N=${N}：用量 0 也是有讀數，不亮`)
    assert.equal(isCompactHot(N - 2, N, T), false, `N=${N}：差一輪（已壓縮 N-2 次）就算用量到門檻也不亮`)
    assert.equal(isCompactHot(N - 2, N, 100), false)
    assert.equal(isCompactHot(N, N, T), true, `N=${N}：已壓縮 N 次用量到門檻亮`)
    assert.equal(isCompactHot(N + 3, N, T - 1), false, `N=${N}：壓縮再多次，用量不到門檻還是不亮`)
  }
})

test('沒有用量讀數：只看已壓縮次數 ≥ N（和有讀數那條的基準差一）', () => {
  for (const N of [2, 3, 4, 10]) {
    assert.equal(isCompactHot(N - 2, N, null), false, `N=${N}：已壓縮 N-2 次不亮`)
    assert.equal(isCompactHot(N - 1, N, null), false, `N=${N}：沒讀數時已壓縮 N-1 次還不亮（輪數 N 要有到門檻的讀數才算；沒讀數得壓縮滿 N 次）`)
    assert.equal(isCompactHot(N, N, null), true, `N=${N}：已壓縮 N 次亮`)
    assert.equal(isCompactHot(N + 1, N, null), true)
  }
})

test('次數或 N 缺、N 不合理：一律不亮（有讀數與沒讀數都一樣）', () => {
  for (const pct of [null, 0, 50, T, 100]) {
    assert.equal(isCompactHot(3, null, pct), false, `沒有 N（pct=${pct}）`)
    assert.equal(isCompactHot(3, undefined, pct), false)
    assert.equal(isCompactHot(null, 3, pct), false, `沒有已壓縮次數（pct=${pct}）`)
    assert.equal(isCompactHot(undefined, 3, pct), false)
    assert.equal(isCompactHot(5, 0, pct), false, `N=0 不算（pct=${pct}）`)
  }
})

test('usageView：用量讀數取名單的 contextPct，沒有才取用量裡的 ctxPct；兩個都沒有就走「沒讀數」那條', () => {
  assert.equal(hotAt(T + 1, 3, 4), true); assert.equal(hotAt(50, 3, 4), false, '用量 50% 輪數到了：不亮')
  assert.equal(hotAt(T, 3, 4), true); assert.equal(hotAt(T - 1, 3, 4), false)
  assert.equal(hotAt(T + 1, 2, 4), false, '輪數差一：就算用量超過門檻也不亮')
  const fromUsage = (ctxPct, compact) => usageView(F({ contextPct: null }, U({ ctxPct, compact, compactLimit: 4 }))).compact.hot
  assert.equal(fromUsage(95, 3), true, '名單沒給，用用量裡的 ctxPct'); assert.equal(fromUsage(60, 3), false)
  assert.equal(fromUsage(null, 3), false, '兩邊都沒有讀數：已壓縮 3 次、N=4，沒讀數要壓縮滿 4 次')
  assert.equal(fromUsage(null, 4), true, '兩邊都沒有讀數：已壓縮 4 次 ≥ N=4 亮')
  assert.equal(hotAt(null, 4, 4), true); assert.equal(hotAt(null, 3, 4), false)
  assert.equal(hotAt(NaN, 4, 4), true, '不是數字的讀數當沒有，走沒讀數那條'); assert.equal(hotAt('x', 3, 4), false)
  assert.equal(hotAt(95, 3, null), false, 'N 缺（後台沒帶、本機也沒設）：不亮'); assert.equal(hotAt(95, 3, null, { compactLimit: 4 }), true, 'N 缺但本機設定有：用本機的')
  assert.equal(hotAt(95, 3, null, { compactLimit: 5 }), false)
  assert.equal(hotAt(50, 3, null, { compactLimit: 4 }), false, '本機設定的 N 也一樣要用量到門檻')
  const v = usageView(F({ contextPct: 50 }, U({ compact: 3, compactLimit: 4 }))).compact
  assert.equal(v.title, '已壓縮 3 次', '還沒到的提示只講次數、不說請交接'); assert.equal(v.hot, false)
  assert.equal(usageView(F({ contextPct: 95 }, U({ compact: 3, compactLimit: 4 }))).compact.title, '已壓縮 3 次，請交接')
})

test('電腦的琥珀色、手機條上的琥珀色與手機抽屜的「請交接」是同一個旗標：同時跟著規則亮、同時熄', () => {
  const N = 4
  const cases = [
    { name: '用量低（50%）輪數已到', pct: 50, compact: N - 1, want: false },
    { name: '用量差一點到門檻', pct: T - 1, compact: N - 1, want: false },
    { name: '用量剛到門檻', pct: T, compact: N - 1, want: true },
    { name: '用量 100%', pct: 100, compact: N, want: true },
    { name: '用量夠但差一輪', pct: 95, compact: N - 2, want: false },
    { name: '沒讀數、已壓縮 N-1 次', pct: null, compact: N - 1, want: false },
    { name: '沒讀數、已壓縮 N 次', pct: null, compact: N, want: true },
  ]
  for (const c of cases) {
    const v = usageView(F({ contextPct: c.pct }, U({ compact: c.compact, compactLimit: N })))
    const desk = mountComponent(UsageBar, { view: v }), phone = mountComponent(UsageBar, { view: v, phone: true }), sheet = mountComponent(UsageSheet, { view: v })
    try {
      assert.equal(v.compact.hot, c.want, `${c.name}：旗標`)
      assert.equal(!!desk.find('.usage-compact.is-hot'), c.want, `${c.name}：電腦條上的琥珀色`)
      assert.equal(!!phone.find('.usage-compact.is-hot'), c.want, `${c.name}：手機條上的琥珀色`)
      assert.equal(!!sheet.find('.usage-sheet-hot'), c.want, `${c.name}：手機抽屜的「請交接」那一行`)
      if (c.want) assert.equal(sheet.find('.usage-sheet-hot').textContent.trim(), `已壓縮 ${c.compact} 次，請交接`)
      else assert.doesNotMatch(sheet.find('.usage-sheet').textContent, /請交接/)
    } finally { desk.unmount(); phone.unmount(); sheet.unmount() }
  }
})

test('電腦端送的鍵名與畫面讀的是同一個：usage_tick.rs 的 compact_limit ↔ roster.mjs 的 compact_limit；沒開自動交接就不帶（不是 0）；範圍用 clamp_n', () => {
  const rs = read('src-tauri/src/bridge/core/usage_tick.rs')
  const prod = rustProd(rs)
  const key = prod.match(/obj\.insert\("([a-z_]+)"\.to_string\(\), serde_json::json!\(n\)\)/)
  assert.ok(key, '電腦端找不到把次數放進用量列的那一行')
  assert.equal(key[1], 'compact_limit', '電腦端送的鍵名要是 compact_limit（後台 asn_relay_partner_usage_put 收的名字）')
  assert.equal(usageOf({ compact: 1, [key[1]]: 3 }).compactLimit, 3, '電腦端送的鍵名，畫面（roster.mjs 的 usageOf）要讀得到')
  const report = prod.split('fn usage_report_rows(')[1].split('\n    }\n')[0]
  assert.match(report, /with_compact_limit\(rows, self\.compact_limit\(\)\)/, '用量列要經 with_compact_limit 帶次數')
  assert.match(prod, /\(!handoff_off\)\.then_some\(n\)/, '沒開自動交接要整個欄位不帶，不能改成帶 0')
  assert.match(prod, /crate::bridge::compact::clamp_n\(Some\(i64::from\(n\)\)\)/, '送出的次數要夾進設定頁的範圍（clamp_n）')
  assert.match(prod, /Some\(s\) => \(s\.compact_handoff_off, s\.compact_handoff_n\)/, '讀設定的方式與自動交接巡檢（compact_notice.rs）一致')
  assert.match(read('src-tauri/src/bridge/core/compact_notice.rs'), /Some\(s\) => \(!s\.compact_handoff_off, s\.compact_handoff_n, s\.compact_handoff_quota_pct\)/, '自動交接巡檢讀設定的寫法變了：usage_tick.rs 的 compact_limit 要一起改')
})
