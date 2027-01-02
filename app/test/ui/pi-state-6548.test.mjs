import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { RAW_STATUS, STATUS_NOTE, screenStatusOf } from '../../ui/lib/partner/partner-status.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'

const NOW = Date.parse('2026-12-23T10:00:00Z')
const PI_RS = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/src/bridge/engines/pi.rs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

const rustConst = name => {
  const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(PI_RS)
  assert.ok(m, `pi.rs 要有 ${name}`)
  return m[1]
}
const armValue = arm => {
  const at = PI_RS.indexOf('fn registry_status(')
  assert.ok(at >= 0, 'pi.rs 要有 registry_status')
  const m = new RegExp(`${arm} => (\\w+)`).exec(PI_RS.slice(at, PI_RS.indexOf('\n}\n', at)))
  assert.ok(m, `registry_status 要有 ${arm} 這一支`)
  return rustConst(m[1])
}

const SOURCE = rustConst('STATE_SOURCE')
const OPEN = armValue('Some\\("busy"\\)')
const CLOSED = armValue('Some\\("idle"\\)')
const UNREAD = armValue('_')

const entry = status => ({ name: 'pi-甲', status, cwd_label: 'proj', engine: 'pi', partner_id: 'p_11111111111111111111', state_source: SOURCE })
const stateOf = (status, online = true) => partnerStateOf(rosterEntryReport(entry(status), online), NOW)

test('#6548 Rust 名單帶的來源是契約登記過的 Pi 來源', () => {
  assert.equal(SOURCE, 'pi-registry')
  assert.equal(STATE_SOURCES[SOURCE]?.engine, 'pi')
  assert.equal(rustConst('ENGINE_ID'), 'pi')
})

test('#6548 登記檔 state 缺值或亂寫送的原始值，畫面與契約都是 unknown，不是閒置', () => {
  assert.deepEqual([OPEN, CLOSED, UNREAD], ['busy', 'idle', 'unknown'])
  assert.equal(RAW_STATUS[UNREAD]?.origin, 'bridge')
  assert.equal(screenStatusOf(UNREAD), 'unknown')
  assert.equal(stateOf(UNREAD).state, 'unknown')
})

test('#6548 Pi 名單條目經 partnerStateOf：忙碌、閒置、離線，來源標成引擎回報', () => {
  const busy = stateOf(OPEN)
  assert.deepEqual([busy.state, busy.source, busy.engine, busy.via, busy.lastProgressAt], ['busy', SOURCE, 'pi', 'engine', null])
  assert.equal(stateOf(CLOSED).state, 'idle')
  assert.equal(stateOf(CLOSED, false).state, 'offline')
})

test('#6548 等待類的值 Pi 登記檔報不出來，一律 unknown', () => {
  const waiting = Object.keys(RAW_STATUS).filter(raw => RAW_STATUS[raw].to === 'away')
  assert.ok(waiting.includes('waiting'))
  for (const status of waiting) assert.equal(stateOf(status).state, 'unknown', status)
})

test('#6548 Pi 要重新登入、額度用完算卡住，名單照樣寫出是哪一種', () => {
  for (const status of ['login-required', 'quota']) {
    const r = stateOf(status)
    assert.deepEqual([r.state, r.heldBy], ['held', status])
    const [f] = buildFriends([{ id: 'T', agents: [entry(status)] }], { selfNode: 'T' })
    assert.equal(f.status, status)
    assert.ok(STATUS_NOTE[status], '名單灰字')
  }
})
