import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { RAW_STATUS, screenStatusOf } from '../../ui/lib/partner/partner-status.mjs'

const NOW = Date.parse('2026-12-23T10:00:00Z')
const CODEX_RS = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/src/bridge/engines/codex.rs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const ROSTER_RS = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/src/bridge/roster.rs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const P = n => `p_${String(n).repeat(20)}`

const rustConst = name => {
  const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(CODEX_RS)
  assert.ok(m, `codex.rs 要有 ${name}`)
  return m[1]
}
const turnStatusBody = () => {
  const at = CODEX_RS.indexOf('fn turn_status(')
  assert.ok(at >= 0, 'codex.rs 要有 turn_status')
  return CODEX_RS.slice(at, CODEX_RS.indexOf('\n}\n', at))
}
const armValue = arm => {
  const m = new RegExp(`${arm} => (\\w+)`).exec(turnStatusBody())
  assert.ok(m, `turn_status 要有 ${arm} 這一支`)
  return rustConst(m[1])
}

const SOURCE = rustConst('STATE_SOURCE')
const UNREAD = armValue('None')
const OPEN = armValue('if turns\\.first\\(\\)\\.is_some_and\\(turn_open\\)')
const CLOSED = armValue('Some\\(_\\)')

const entry = (n, status, over = {}) => ({ name: `codex-${n}`, status, cwd_label: 'proj', engine: 'codex', partner_id: P(n), state_source: SOURCE, ...over })
const stateOf = (e, online = true) => partnerStateOf(rosterEntryReport(e, online), NOW)

test('#4488 Rust 名單帶的來源是契約登記過的 Codex 來源，欄位名照名單 JSON 慣例', () => {
  assert.equal(SOURCE, 'codex-app-server')
  assert.ok(Object.prototype.hasOwnProperty.call(STATE_SOURCES, SOURCE))
  assert.equal(STATE_SOURCES[SOURCE].engine, 'codex')
  assert.equal(rustConst('ENGINE_ID'), STATE_SOURCES[SOURCE].engine)
  assert.ok(ROSTER_RS.includes('o["state_source"] = json!(source)'), 'roster.rs 要把來源寫進名單條目的 state_source')
})

test('#4488 turns/list 讀不到送的原始值登記在對照表，畫面與契約都是 unknown，不是閒置', () => {
  assert.notEqual(UNREAD, CLOSED)
  assert.deepEqual([OPEN, CLOSED], ['busy', 'idle'])
  assert.equal(RAW_STATUS[UNREAD]?.origin, 'bridge')
  assert.equal(screenStatusOf(UNREAD), 'unknown')
  assert.equal(stateOf(entry(1, UNREAD)).state, 'unknown')
  assert.equal(stateOf(entry(1, CLOSED)).state, 'idle')
})

test('#4488 Codex 名單條目經 partnerStateOf：忙碌、閒置、擋住帶 heldBy、離線、未知', () => {
  assert.equal(stateOf(entry(1, OPEN)).state, 'busy')
  assert.equal(stateOf(entry(2, CLOSED)).state, 'idle')
  assert.deepEqual([stateOf(entry(3, 'login-required')).state, stateOf(entry(3, 'login-required')).heldBy], ['held', 'login-required'])
  assert.deepEqual([stateOf(entry(4, 'limit')).state, stateOf(entry(4, 'limit')).heldBy], ['held', 'quota'])
  assert.equal(stateOf(entry(5, CLOSED), false).state, 'offline')
  assert.equal(stateOf(entry(6, UNREAD)).state, 'unknown')
  for (const [n, status] of [[1, OPEN], [2, CLOSED], [3, 'login-required'], [4, 'limit'], [6, UNREAD]]) {
    const s = stateOf(entry(n, status))
    assert.deepEqual([s.partnerId, s.source, s.engine, s.via, s.lastProgressAt], [P(n), SOURCE, 'codex', 'engine', null], `第 ${n} 位`)
  }
})

test('#4488 等核准類的值 Codex 報不出來，一律 unknown', () => {
  for (const status of ['waiting', 'away', 'blocked', 'paused']) assert.equal(stateOf(entry(1, status)).state, 'unknown', status)
})

test('#4488 名單條目沒帶來源、來源不對或沒有夥伴代號，都不算數', () => {
  const { state_source, ...bare } = entry(1, OPEN)
  assert.equal(stateOf(bare).state, 'unknown')
  assert.equal(stateOf(entry(1, OPEN, { state_source: 'codex' })).state, 'unknown')
  assert.equal(stateOf(entry(1, OPEN, { state_source: '' })).state, 'unknown')
  assert.equal(stateOf(entry(1, OPEN, { partner_id: 'codex-1' })).state, 'unknown')
  assert.deepEqual(rosterEntryReport(entry(7, OPEN), true), { partnerId: P(7), source: SOURCE, online: true, status: OPEN })
  assert.deepEqual(rosterEntryReport(null, false), { partnerId: undefined, source: undefined, online: false, status: undefined })
})

test('#4488 名單條目不帶最近進度時間：忙很久也只是忙碌，不會變可能停滯', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(rosterEntryReport(entry(1, OPEN, { last_progress_at: NOW - 60 * 60 * 1000 }), true), 'lastProgressAt'), false)
  assert.equal(stateOf(entry(1, OPEN, { last_progress_at: NOW - 60 * 60 * 1000 })).state, 'busy')
})

test('#7006 Codex 忙碌但對話檔很久沒動，契約回報可能停滯；剛動過的還是忙碌', () => {
  assert.equal(stateOf(entry(8, OPEN, { progress_at: NOW - 11 * 60 * 1000 })).state, 'maybe_stuck')
  assert.equal(stateOf(entry(8, OPEN, { progress_at: NOW - 9 * 60 * 1000 })).state, 'busy')
  assert.equal(stateOf(entry(8, OPEN)).state, 'busy', '沒有時間就不提醒')
})
