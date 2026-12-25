import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MAYBE_STUCK_AFTER_MS, STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'

const NOW = Date.parse('2026-12-24T10:00:00Z')
const STALLED = NOW - MAYBE_STUCK_AFTER_MS - 60_000
const entry = (over = {}) => ({ name: 'T-乙', status: 'busy', cwd_label: 'x', engine: 'claude', partner_id: 'p_22222222222222222222', state_source: 'claude-plugin', mod_loaded: true, progress_at: STALLED, ...over })
const stateOf = (e, online = true) => partnerStateOf(rosterEntryReport(e, online), NOW)
const brief = s => [s.state, s.lastProgressAt]

test('#7006 名單帶了最近進度時間：忙碌超過門檻的 Claude 條目算可能停滯，剛好到門檻還是忙碌', () => {
  for (const state_source of ['claude-plugin', 'claude-session']) {
    assert.deepEqual(brief(stateOf(entry({ state_source }))), ['maybe_stuck', STALLED], state_source)
    const edge = NOW - MAYBE_STUCK_AFTER_MS
    assert.deepEqual(brief(stateOf(entry({ state_source, progress_at: edge }))), ['busy', edge], state_source)
  }
})

test('#7006 沒帶時間、時間不可信、不在忙、離線：都不算可能停滯', () => {
  const { progress_at, ...bare } = entry()
  assert.equal(Object.prototype.hasOwnProperty.call(rosterEntryReport(bare, true), 'lastProgressAt'), false)
  assert.deepEqual(brief(stateOf(bare)), ['busy', null])
  for (const bad of [null, '', String(STALLED), new Date(STALLED).toISOString(), 0, -1, NOW + 1, Number.NaN, {}, true]) assert.deepEqual(brief(stateOf(entry({ progress_at: bad }))), ['busy', null], String(bad))
  assert.equal(stateOf(entry({ status: 'idle' })).state, 'idle')
  assert.equal(stateOf(entry({ status: 'waiting' })).state, 'waiting_user')
  assert.equal(stateOf(entry(), false).state, 'offline')
})

test('#7006 停在等回答、登入、額度的畫面：照讀畫面回報，不算可能停滯', () => {
  const labelOf = code => STUCK_SCREENS.find(s => s.code === code).label
  for (const [code, state] of [['permission', 'waiting_user'], ['login', 'held'], ['usage_limit', 'held']]) assert.equal(stateOf(entry({ detail: labelOf(code) })).state, state, code)
})

test('#7006 只有 Claude 引擎回報的來源收這個時間：別的來源帶了也不採用', () => {
  const others = Object.keys(STATE_SOURCES).filter(k => STATE_SOURCES[k].engine !== 'claude' && STATE_SOURCES[k].tells.includes('busy'))
  assert.ok(others.length >= 4, others.join())
  for (const state_source of others) assert.deepEqual(brief(stateOf(entry({ state_source }))), ['busy', null], state_source)
  assert.deepEqual(brief(stateOf(entry({ state_source: undefined }))), ['unknown', null])
})

const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('#7006 停滯門檻只有一個數字：電腦端與共用契約一樣', () => {
  const m = /const MAYBE_STUCK_AFTER_MS: u64 = ([\d_ *]+);/.exec(read('../../src-tauri/src/launch/progress.rs'))
  assert.ok(m, 'progress.rs 要有 MAYBE_STUCK_AFTER_MS')
  const rust = m[1].replaceAll('_', '').split('*').map(Number).reduce((a, b) => a * b, 1)
  assert.equal(rust, MAYBE_STUCK_AFTER_MS)
})
