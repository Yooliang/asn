import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MAYBE_STUCK_AFTER_MS, STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'

const NOW = Date.parse('2026-12-23T10:00:00Z')
const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const ENGINES_RS = read('../../src-tauri/src/bridge/engines/mod.rs')
const ROSTER_RS = read('../../src-tauri/src/bridge/roster.rs')
const CATALOG_RS = read('../../src-tauri/src/launch/screen_catalog.rs')
const P = n => `p_${String(n).repeat(20)}`
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

const rustConst = name => {
  const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(ENGINES_RS)
  assert.ok(m, `engines/mod.rs 要有 ${name}`)
  return m[1]
}
const PLUGIN = rustConst('CLAUDE_PLUGIN_SOURCE')
const SESSION = rustConst('CLAUDE_SESSION_SOURCE')
const labelOf = code => STUCK_SCREENS.find(s => s.code === code).label

const entry = (n, source, status, over = {}) => ({ name: `T-${n}`, status, cwd_label: 'proj', engine: 'claude', partner_id: P(n), state_source: source, ...over })
const stateOf = (e, online = true) => partnerStateOf(rosterEntryReport(e, online), NOW)
const brief = s => [s.state, s.source, s.via, s.heldBy]

test('#4487 Rust 名單帶的兩個 Claude 來源是契約登記過的鍵，採用與否看名單同一個 mod_loaded', () => {
  assert.deepEqual([PLUGIN, SESSION], ['claude-plugin', 'claude-session'])
  for (const k of [PLUGIN, SESSION]) {
    assert.ok(own(STATE_SOURCES, k), k)
    assert.deepEqual([STATE_SOURCES[k].engine, STATE_SOURCES[k].via], ['claude', 'engine'], k)
  }
  assert.ok(ENGINES_RS.includes('if w.mod_loaded { CLAUDE_PLUGIN_SOURCE } else { CLAUDE_SESSION_SOURCE }'), 'state_source_of 要看 Window 的 mod_loaded')
  assert.ok(ROSTER_RS.includes('super::engines::state_source_of(w)'), 'roster.rs 組名單時把整個視窗交給 state_source_of')
  assert.ok(ROSTER_RS.includes('w.detail = Some(label.to_string());'), '畫面代號在名單上只以代號表的固定說明出現')
})

test('#4487 外掛的 waiting_user：名單是 waiting、預設說明，契約是 waiting_user，via engine', () => {
  const s = stateOf(entry(1, PLUGIN, 'waiting', { detail: '等你回答' }))
  assert.deepEqual(brief(s), ['waiting_user', PLUGIN, 'engine', null])
  assert.deepEqual([s.partnerId, s.engine, s.lastProgressAt], [P(1), 'claude', null])
  assert.deepEqual(brief(stateOf(entry(1, PLUGIN, 'waiting', { detail: 'AskUserQuestion：要刪嗎' }))), ['waiting_user', PLUGIN, 'engine', null])
})

test('#4487 session 檔給的忙碌與閒置照實回報，外掛給的也一樣', () => {
  for (const source of [SESSION, PLUGIN]) {
    assert.deepEqual(brief(stateOf(entry(1, source, 'busy'))), ['busy', source, 'engine', null], source)
    assert.deepEqual(brief(stateOf(entry(2, source, 'idle'))), ['idle', source, 'engine', null], source)
    assert.equal(stateOf(entry(3, source, 'idle'), false).state, 'offline', source)
  }
  assert.deepEqual(brief(stateOf(entry(4, PLUGIN, 'busy', { detail: '背景工作中' }))), ['busy', PLUGIN, 'engine', null])
  assert.deepEqual(brief(stateOf(entry(5, PLUGIN, 'busy', { detail: '排程等待中' }))), ['busy', PLUGIN, 'engine', null])
})

test('#4487 外掛忙碌但名單沒有進度時間：再久也只是忙碌，不會變成可能停滯', () => {
  const old = NOW - 6 * MAYBE_STUCK_AFTER_MS
  const e = entry(1, PLUGIN, 'busy', { last_progress_at: old, at: old, active_at: old })
  assert.equal(own(rosterEntryReport(e, true), 'lastProgressAt'), false)
  assert.deepEqual(brief(stateOf(e)), ['busy', PLUGIN, 'engine', null])
})

test('#4487 讀畫面：等你回答類 → waiting_user via screen；登入 → held login-required；額度 → held quota', () => {
  for (const source of [PLUGIN, SESSION]) {
    for (const code of ['permission', 'trust', 'external_imports', 'question', 'question_view', 'plan_approval', 'other_account', 'switch_model', 'first_run', 'startup_ask']) {
      assert.deepEqual(brief(stateOf(entry(1, source, 'busy', { detail: labelOf(code) }))), ['waiting_user', 'claude-screen', 'screen', null], `${source} ${code}`)
    }
    for (const code of ['login', 'login_code']) {
      assert.deepEqual(brief(stateOf(entry(2, source, 'idle', { detail: labelOf(code) }))), ['held', 'claude-screen', 'screen', 'login-required'], `${source} ${code}`)
    }
    for (const code of ['usage_limit', 'usage_menu']) {
      assert.deepEqual(brief(stateOf(entry(3, source, 'busy', { detail: labelOf(code) }))), ['held', 'claude-screen', 'screen', 'quota'], `${source} ${code}`)
    }
  }
  assert.deepEqual(brief(stateOf(entry(4, PLUGIN, 'waiting', { detail: labelOf('permission') }))), ['waiting_user', 'claude-screen', 'screen', null])
  assert.deepEqual(brief(stateOf(entry(5, SESSION, null, { detail: labelOf('usage_limit') }))), ['held', 'claude-screen', 'screen', 'quota'])
  assert.deepEqual(rosterEntryReport(entry(6, PLUGIN, 'busy', { detail: labelOf('login') }), true), { partnerId: P(6), source: 'claude-screen', online: true, status: 'login-required' })
})

test('#4487 其他畫面代號與一般說明：維持名單狀態與原來源', () => {
  const others = STUCK_SCREENS.filter(s => s.status == null).map(s => s.code)
  assert.ok(['bypass_warning', 'attention', 'held_message', 'unknown'].every(c => others.includes(c)), others.join())
  for (const code of others) {
    assert.deepEqual(brief(stateOf(entry(1, PLUGIN, 'busy', { detail: labelOf(code) }))), ['busy', PLUGIN, 'engine', null], code)
    assert.deepEqual(brief(stateOf(entry(2, SESSION, 'idle', { detail: labelOf(code) }))), ['idle', SESSION, 'engine', null], code)
  }
  for (const detail of ['', '   ', '等你回答', '狀態不明', '額度', '額度用完了', 42, null]) {
    assert.deepEqual(brief(stateOf(entry(3, SESSION, 'idle', { detail }))), ['idle', SESSION, 'engine', null], String(detail))
  }
})

test('#4487 讀畫面只用在 Claude 引擎回報的條目：別的引擎、沒來源、離線都不換', () => {
  const quota = labelOf('usage_limit')
  assert.deepEqual(brief(stateOf({ ...entry(1, 'codex-app-server', 'idle', { detail: quota }), engine: 'codex' })), ['idle', 'codex-app-server', 'engine', null])
  assert.deepEqual(brief(stateOf(entry(2, 'acp-worker', 'idle', { detail: quota }))), ['idle', 'acp-worker', 'engine', null])
  const { state_source, ...bare } = entry(3, SESSION, 'idle', { detail: quota })
  assert.equal(stateOf(bare).state, 'unknown')
  assert.equal(stateOf(entry(4, PLUGIN, 'offline', { detail: quota }), false).state, 'offline')
  assert.equal(stateOf(entry(5, PLUGIN, 'busy', { detail: quota, partner_id: 'T-5' })).state, 'unknown')
})

test('#4487 畫面對映只有一份：放在 Rust 代號表旁的 status_of，產出到 stuck-screens.mjs；等你回答類就是說明開頭為「等你回答：」的那幾個，同一句說明不會對到兩種狀態', () => {
  assert.ok(CATALOG_RS.includes('pub(crate) fn status_of(kind: K) -> Option<&\'static str>'), 'screen_catalog.rs 依畫面種類給 status')
  assert.ok(STUCK_SCREENS.every(s => own(s, 'status')), '產出檔每一列都有 status')
  const asking = STUCK_SCREENS.filter(s => s.label.startsWith('等你回答：')).map(s => s.code).sort()
  assert.deepEqual(STUCK_SCREENS.filter(s => s.status === 'waiting').map(s => s.code).sort(), asking)
  assert.deepEqual(STUCK_SCREENS.filter(s => s.status === 'login-required').map(s => s.code).sort(), ['login', 'login_code'])
  assert.deepEqual(STUCK_SCREENS.filter(s => s.status === 'quota').map(s => s.code).sort(), ['usage_limit', 'usage_menu'])
  const byLabel = new Map()
  for (const s of STUCK_SCREENS) byLabel.set(s.label, [...(byLabel.get(s.label) ?? []), s.status])
  for (const [label, statuses] of byLabel) assert.equal(new Set(statuses).size, 1, label)
  assert.ok(STATE_SOURCES['claude-screen'].tells.includes('waiting') && STATE_SOURCES['claude-screen'].tells.includes('held'))
})
