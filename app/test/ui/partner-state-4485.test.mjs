import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCREEN_STATUS, RAW_STATUS } from '../../ui/lib/partner/partner-status.mjs'
import { PARTNER_STATES, MAYBE_STUCK_AFTER_MS, SCREEN_TO_STATE, STATE_SOURCES, STATE_RECORD_KEYS, partnerStateOf } from '../../ui/lib/partner/partner-state.mjs'

const NOW = Date.parse('2026-12-22T10:00:00Z')
const P1 = 'p_0123456789abcdef0123'
const P2 = 'p_aaaaaaaaaaaaaaaaaaaa'
const P3 = 'p_bbbbbbbbbbbbbbbbbbbb'
const P4 = 'p_cccccccccccccccccccc'
const MIN = 60 * 1000

const report = over => ({ partnerId: P1, source: 'acp-worker', online: true, status: 'busy', ...over })
const stateOf = (over, now = NOW) => partnerStateOf(report(over), now).state

test('#4485 狀態集合含單上五態（忙碌、等使用者、可能停滯、離線、未知），另有閒置與擋住', () => {
  for (const s of ['busy', 'waiting_user', 'maybe_stuck', 'offline', 'unknown', 'idle', 'held']) assert.ok(PARTNER_STATES.includes(s), s)
  assert.equal(new Set(PARTNER_STATES).size, PARTNER_STATES.length)
})

test('#4485 partner-status.mjs 的每一種畫面狀態都對到一個契約狀態（畫面多一種沒對就紅）', () => {
  assert.deepEqual(Object.keys(SCREEN_TO_STATE).sort(), Object.keys(SCREEN_STATUS).sort())
  for (const [screen, state] of Object.entries(SCREEN_TO_STATE)) assert.ok(PARTNER_STATES.includes(state), `${screen} → ${state}`)
})

test('#4485 橋送的每一種原始狀態值經 partner-status.mjs 對到契約狀態（逐值釘住）', () => {
  const expected = {
    idle: 'idle', online: 'idle',
    busy: 'busy', running: 'busy', working: 'busy', thinking: 'busy',
    waiting: 'waiting_user', away: 'waiting_user', blocked: 'waiting_user', paused: 'waiting_user',
    stopped: 'held', 'login-required': 'held', quota: 'held', limit: 'held', unavailable: 'held',
    unknown: 'unknown',
  }
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(RAW_STATUS).sort())
  for (const [raw, state] of Object.entries(expected)) assert.equal(stateOf({ status: raw }), state, raw)
})

test('#4485 畫面狀態逐一釘住：執行中・僅顯示與狀態不明不算閒置也不算忙碌，等你按確認算等使用者', () => {
  assert.deepEqual({ ...SCREEN_TO_STATE }, {
    online: 'idle', busy: 'busy', away: 'waiting_user', awaiting: 'waiting_user', offline: 'offline',
    running: 'unknown', unknown: 'unknown',
    stopped: 'held', 'login-required': 'held', quota: 'held', unavailable: 'held',
    maybe_stuck: 'maybe_stuck',
  })
})

test('#4485 busy 不等於正在有輸出：忙碌不帶進度時間仍是忙碌，有輸出不會讓閒置變忙碌', () => {
  const busyNoProgress = partnerStateOf(report({ status: 'busy' }), NOW)
  assert.equal(busyNoProgress.state, 'busy')
  assert.equal(busyNoProgress.lastProgressAt, null)
  assert.equal(stateOf({ status: 'idle', lastProgressAt: NOW - 1000 }), 'idle')
  assert.equal(stateOf({ status: 'busy', lastProgressAt: NOW - 1000 }), 'busy')
})

test('#4485 unknown 不被當成 idle 或 stuck', () => {
  const oldProgress = NOW - 60 * MIN
  assert.equal(stateOf({ status: undefined, lastProgressAt: oldProgress }), 'unknown')
  assert.equal(stateOf({ status: '' }), 'unknown')
  assert.equal(stateOf({ status: '   ' }), 'unknown')
  assert.equal(stateOf({ status: 'frobnicate', lastProgressAt: oldProgress }), 'unknown')
  assert.equal(stateOf({ online: undefined, status: 'idle' }), 'unknown')
  assert.equal(stateOf({ source: 'pi-screen', status: 'idle' }), 'unknown')
  assert.equal(stateOf({ source: 'pi-screen', status: 'busy', lastProgressAt: oldProgress }), 'unknown')
})

test('#4485 缺欄位降級 unknown：夥伴代號、來源、在不在線、狀態值缺一個都回 unknown', () => {
  for (const field of ['partnerId', 'source', 'online', 'status']) {
    const r = report({ lastProgressAt: NOW - 60 * MIN })
    delete r[field]
    assert.equal(partnerStateOf(r, NOW).state, 'unknown', field)
  }
  assert.equal(stateOf({ partnerId: 'Alice' }), 'unknown')
  assert.equal(stateOf({ online: 'yes' }), 'unknown')
  assert.equal(partnerStateOf(undefined, NOW).state, 'unknown')
  assert.equal(partnerStateOf(null, NOW).state, 'unknown')
  assert.equal(stateOf({ lastProgressAt: undefined }), 'busy')
})

test('#4485 來源沒登記就回 unknown，原型上的名字不算登記', () => {
  for (const source of ['codex', 'claude', 'constructor', '__proto__', 'toString', '', 42]) {
    const r = partnerStateOf(report({ source }), NOW)
    assert.equal(r.state, 'unknown', String(source))
    assert.equal(r.source, null)
  }
})

test('#4485 各引擎來源只報得出自己有的訊號，報不出的回 unknown 而不是閒置', () => {
  assert.equal(stateOf({ source: 'codex-app-server', status: 'waiting' }), 'unknown')
  assert.equal(stateOf({ source: 'pi-registry', status: 'waiting' }), 'unknown')
  assert.equal(stateOf({ source: 'claude-screen', status: 'busy' }), 'unknown')
  assert.equal(stateOf({ source: 'pi-screen', status: 'idle' }), 'unknown')
  assert.equal(stateOf({ source: 'codex-app-server', status: 'busy' }), 'busy')
  assert.equal(stateOf({ source: 'codex-app-server', status: 'limit' }), 'held')
  assert.equal(stateOf({ source: 'pi-registry', status: 'idle' }), 'idle')
  assert.equal(stateOf({ source: 'grok-screen', status: 'waiting' }), 'waiting_user')
  assert.equal(stateOf({ source: 'codex-screen', status: 'waiting' }), 'waiting_user')
  assert.equal(stateOf({ source: 'codex-screen', status: 'busy' }), 'unknown')
  assert.equal(stateOf({ source: 'codex-screen', status: 'idle' }), 'unknown')
  assert.equal(stateOf({ source: 'claude-plugin', status: 'waiting' }), 'waiting_user')
})

test('#4485 等使用者分得出引擎回報與讀畫面兩類', () => {
  const engine = partnerStateOf(report({ source: 'acp-worker', status: 'waiting' }), NOW)
  const screen = partnerStateOf(report({ source: 'claude-screen', status: 'waiting' }), NOW)
  assert.deepEqual([engine.state, engine.via, engine.engine], ['waiting_user', 'engine', 'acp'])
  assert.deepEqual([screen.state, screen.via, screen.engine], ['waiting_user', 'screen', 'claude'])
  const codexScreen = partnerStateOf(report({ source: 'codex-screen', status: 'waiting' }), NOW)
  assert.deepEqual([codexScreen.state, codexScreen.via, codexScreen.engine], ['waiting_user', 'screen', 'codex'])
})

test('#4485 矩陣六個引擎都有登記的來源，來源的方式只分引擎回報與讀畫面', () => {
  const engines = new Set(Object.values(STATE_SOURCES).map(s => s.engine))
  assert.deepEqual([...engines].sort(), ['acp', 'claude', 'codex', 'grok', 'muse', 'pi'])
  for (const [name, s] of Object.entries(STATE_SOURCES)) {
    assert.ok(['engine', 'screen'].includes(s.via), name)
    for (const t of s.tells) assert.ok(['busy', 'waiting', 'held'].includes(t), `${name}：${t}`)
  }
})

test('#4485 offline 優先於其他：不在線就是離線，不看狀態值與進度時間', () => {
  const stale = NOW - 60 * MIN
  for (const status of ['busy', 'idle', 'waiting', 'login-required', 'frobnicate', undefined]) {
    assert.equal(stateOf({ online: false, status, lastProgressAt: stale }), 'offline', String(status))
  }
  assert.equal(stateOf({ source: 'muse-heartbeat', online: false }), 'offline')
  assert.equal(stateOf({ source: 'claude-screen', online: false, status: 'busy' }), 'offline')
})

test('#4485 maybe_stuck 門檻：忙碌而且可靠的最近進度時間超過 10 分鐘才成立', () => {
  assert.equal(MAYBE_STUCK_AFTER_MS, 10 * MIN)
  const over = partnerStateOf(report({ lastProgressAt: NOW - MAYBE_STUCK_AFTER_MS - 1 }), NOW)
  assert.equal(over.state, 'maybe_stuck')
  assert.equal(over.lastProgressAt, NOW - MAYBE_STUCK_AFTER_MS - 1)
  assert.equal(stateOf({ lastProgressAt: NOW - MAYBE_STUCK_AFTER_MS }), 'busy')
  assert.equal(stateOf({ lastProgressAt: NOW - 1 }), 'busy')
  assert.equal(stateOf({ source: 'codex-app-server', lastProgressAt: NOW - 30 * MIN }), 'maybe_stuck')
})

test('#4485 maybe_stuck 只看可靠的進度時間：缺、未來、不是數字、0、沒有現在時間都不算停滯', () => {
  for (const at of [undefined, null, NOW + 60 * MIN, Number.NaN, Infinity, '1700000000000', 0, -5]) {
    const r = partnerStateOf(report({ lastProgressAt: at }), NOW)
    assert.equal(r.state, 'busy', String(at))
    assert.equal(r.lastProgressAt, null, String(at))
  }
  for (const now of [undefined, null, Number.NaN, Infinity, '2026-12-22']) assert.equal(partnerStateOf(report({ lastProgressAt: NOW - 60 * MIN }), now).state, 'busy', String(now))
})

test('#4485 maybe_stuck 只從忙碌來：等使用者、閒置、擋住久沒進度都不算停滯', () => {
  const stale = NOW - 60 * MIN
  assert.equal(stateOf({ status: 'waiting', lastProgressAt: stale }), 'waiting_user')
  assert.equal(stateOf({ status: 'idle', lastProgressAt: stale }), 'idle')
  assert.equal(stateOf({ status: 'quota', lastProgressAt: stale }), 'held')
})

test('#4485 擋住帶原因：要重新登入、額度用完、已停止、暫時不可用都留住不能處理信的原因', () => {
  const heldBy = status => partnerStateOf(report({ status }), NOW).heldBy
  assert.equal(heldBy('login-required'), 'login-required')
  assert.equal(heldBy('limit'), 'quota')
  assert.equal(heldBy('stopped'), 'stopped')
  assert.equal(heldBy('unavailable'), 'unavailable')
  assert.equal(heldBy('busy'), null)
  assert.equal(heldBy('waiting'), null)
})

test('#4485 擋住也只認報得出的來源：Codex 與 Pi 的額度與登入、ACP 健康狀態、Claude 卡住畫面才算，其餘回 unknown', () => {
  assert.equal(stateOf({ source: 'claude-screen', status: 'quota' }), 'held')
  assert.equal(stateOf({ source: 'claude-screen', status: 'login-required' }), 'held')
  assert.equal(stateOf({ source: 'codex-app-server', status: 'login-required' }), 'held')
  assert.equal(stateOf({ source: 'acp-worker', status: 'stopped' }), 'held')
  assert.equal(stateOf({ source: 'muse-heartbeat', status: 'quota' }), 'unknown')
  assert.equal(stateOf({ source: 'pi-registry', status: 'login-required' }), 'held')
  assert.equal(stateOf({ source: 'pi-registry', status: 'quota' }), 'held')
  assert.equal(stateOf({ source: 'claude-plugin', status: 'quota' }), 'unknown')
  assert.equal(stateOf({ source: 'grok-screen', status: 'stopped' }), 'unknown')
  assert.equal(partnerStateOf(report({ source: 'muse-heartbeat', status: 'quota' }), NOW).heldBy, null)
  const tellsHeld = Object.entries(STATE_SOURCES).filter(([, s]) => s.tells.includes('held')).map(([k]) => k).sort()
  assert.deepEqual(tellsHeld, ['acp-worker', 'claude-screen', 'codex-app-server', 'pi-registry'])
})

test('#4485 多夥伴同時各自獨立：一起算、倒過來算、單獨算結果都一樣，輸入不被改動', () => {
  const reports = [
    { partnerId: P1, source: 'claude-plugin', online: true, status: 'busy', lastProgressAt: NOW - 20 * MIN },
    { partnerId: P2, source: 'acp-worker', online: true, status: 'waiting' },
    { partnerId: P3, source: 'pi-registry', online: false, status: 'busy' },
    { partnerId: P4, source: 'muse-heartbeat', online: true },
  ]
  const before = structuredClone(reports)
  const together = reports.map(r => partnerStateOf(r, NOW))
  const reversed = [...reports].reverse().map(r => partnerStateOf(r, NOW)).reverse()
  const alone = reports.map(r => partnerStateOf(structuredClone(r), NOW))
  assert.deepEqual(together.map(r => [r.partnerId, r.state]), [[P1, 'maybe_stuck'], [P2, 'waiting_user'], [P3, 'offline'], [P4, 'unknown']])
  assert.deepEqual(reversed, together)
  assert.deepEqual(alone, together)
  assert.deepEqual(reports, before)
})

test('#4485 每一筆都帶同一組欄位：夥伴代號、狀態、訊號來源、引擎、方式、最近進度時間、擋住原因', () => {
  const samples = [report(), report({ source: 'nope' }), report({ online: false }), report({ status: 'quota' }), report({ lastProgressAt: NOW - 60 * MIN })]
  for (const r of samples) assert.deepEqual(Object.keys(partnerStateOf(r, NOW)).sort(), [...STATE_RECORD_KEYS].sort())
  const busy = partnerStateOf(report({ source: 'claude-plugin', lastProgressAt: NOW - 2 * MIN }), NOW)
  assert.deepEqual(busy, { partnerId: P1, state: 'busy', source: 'claude-plugin', engine: 'claude', via: 'engine', lastProgressAt: NOW - 2 * MIN, heldBy: null })
})

test('#6573 Muse 自己回報的忙閒與等使用者：busy 得 busy、away／waiting 得 waiting_user、online 得 idle，不在線一律 offline', () => {
  const muse = over => partnerStateOf({ partnerId: P1, source: 'muse-heartbeat', online: true, ...over }, NOW)
  assert.equal(muse({ status: 'busy' }).state, 'busy')
  assert.equal(muse({ status: 'away' }).state, 'waiting_user')
  assert.equal(muse({ status: 'waiting' }).state, 'waiting_user')
  assert.equal(muse({ status: 'online' }).state, 'idle')
  assert.equal(muse({ status: 'busy' }).via, 'engine')
  for (const status of ['busy', 'away', 'waiting', 'online']) assert.equal(muse({ status, online: false }).state, 'offline', status)
  assert.equal(muse({ status: 'quota' }).state, 'unknown')
  assert.equal(muse({ status: 'busy' }).lastProgressAt, null)
})

test('#6556 沒有來源的離線條目算離線：夥伴代號合法、不在線就是 offline，在線或沒說仍是 unknown', () => {
  for (const source of [undefined, null, '', 'frobnicate', '__proto__']) {
    const off = partnerStateOf({ partnerId: P1, source, online: false }, NOW)
    assert.deepEqual(off, { partnerId: P1, state: 'offline', source: null, engine: null, via: null, lastProgressAt: null, heldBy: null }, String(source))
    assert.equal(partnerStateOf({ partnerId: P1, source, online: true, status: 'idle' }, NOW).state, 'unknown', String(source))
    assert.equal(partnerStateOf({ partnerId: P1, source, status: 'idle' }, NOW).state, 'unknown', String(source))
  }
  assert.equal(partnerStateOf({ partnerId: 'Alice', online: false }, NOW).state, 'unknown')
  assert.equal(partnerStateOf({ online: false }, NOW).state, 'unknown')
  assert.deepEqual(STATE_RECORD_KEYS, Object.keys(partnerStateOf({ partnerId: P1, online: false }, NOW)))
})
