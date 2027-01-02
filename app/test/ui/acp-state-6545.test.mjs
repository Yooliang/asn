import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { DETAIL_TEXT, RAW_STATUS } from '../../ui/lib/partner/partner-status.mjs'
import { overlayPresence } from '../../ui/lib/partner/presence-status.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { statusGroupOf } from '../../ui/lib/roster/activity.mjs'
import { boxView, chatStateIn, waitTone, waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { PID } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-23T10:00:00Z')
const ACP_RS = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/src/bridge/engines/acp.rs', import.meta.url)), 'utf8')
const rustConst = name => {
  const m = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(ACP_RS)
  assert.ok(m, `acp.rs 要有 ${name}`)
  return m[1]
}
const SOURCE = rustConst('STATE_SOURCE')
const entry = o => ({ name: '小葛', status: 'waiting', cwd_label: '工作者', engine: 'grok', partner_id: PID('Q', '小葛'), state_source: SOURCE, ...o })
const friendOf = o => buildFriends([{ id: 'Q', name: '辦公室', agents: [entry(o)] }], { selfNode: 'T', selfName: 'T-ASN' })[0]
const others = [...Object.keys(STATE_SOURCES).filter(k => k !== SOURCE && STATE_SOURCES[k].tells.includes('waiting')), undefined]

test('#6545 Rust 名單帶的來源是契約登記過的 ACP 來源', () => {
  assert.equal(SOURCE, 'acp-worker')
  assert.equal(STATE_SOURCES[SOURCE].engine, rustConst('ENGINE_ID'))
})

test('#6545 ACP 名單條目經 partnerStateOf：有待答的核准是等使用者，來源是引擎回報', () => {
  const at = (status, online = true) => partnerStateOf(rosterEntryReport(entry({ status }), online), NOW)
  const w = at('waiting')
  assert.deepEqual([w.state, w.source, w.engine, w.via], ['waiting_user', SOURCE, 'acp', 'engine'])
  assert.deepEqual(['busy', 'idle', 'login-required', 'quota', 'stopped'].map(s => at(s).state), ['busy', 'idle', 'held', 'held', 'held'])
  assert.equal(at('waiting', false).state, 'offline')
})

test('#6545 ACP 等核准：名單照樣舉手、歸在待處理，詳情寫「等你回應」，但不出選擇框、不列「等待選擇」', () => {
  const f = friendOf()
  assert.equal(f.status, 'away')
  assert.equal(f.needsInput, true)
  assert.equal(f.stateEntry.state_source, SOURCE)
  assert.equal(waitTone(f), 'normal')
  assert.equal(statusGroupOf(f), 'pending')
  assert.equal(DETAIL_TEXT[entry().status], '等你回應')
  for (const canOpen of [true, false]) assert.equal(boxView({ friend: f, canOpen }), null)
  assert.equal(waitsChoice(f), false)
  assert.notEqual(chatStateIn([f])(f.id), false, '不能當成明確沒在等')
  assert.equal(waitTone(friendOf({ status: 'busy' })), '')
})

test('#6545 別的報得出等人的來源與沒帶來源的，等人時照舊出選擇框', () => {
  assert.ok(others.length > 5)
  for (const state_source of others) {
    const f = friendOf({ state_source })
    assert.equal(boxView({ friend: f, canOpen: false })?.away, '請到「辦公室」選擇', String(state_source))
    assert.equal(boxView({ friend: f, canOpen: true })?.mode, 'open', String(state_source))
    assert.equal(waitsChoice(f), true, String(state_source))
    assert.equal(waitTone(f), 'normal', String(state_source))
  }
})

test('#6545 名單還沒更新、先收到即時狀態變成等人：ACP 也不出框，別的來源照舊出', () => {
  const live = { joined: true, by_node: { Q: { [PID('Q', '小葛')]: 'w' } } }
  const after = o => { const f = friendOf({ status: 'busy', ...o }); return overlayPresence(new Map([[f.id, f]]), 'T', live).get(f.id) }
  const acp = after({})
  assert.deepEqual([acp.status, acp.needsInput], ['away', true])
  assert.equal(boxView({ friend: acp, canOpen: false }), null)
  assert.equal(waitTone(acp), 'normal')
  assert.equal(boxView({ friend: after({ state_source: 'claude-plugin' }), canOpen: false }).mode, 'away')
})

test('#6545 ACP 停在真的要選的畫面字、或有詢問內容時，框照舊出', () => {
  const label = STUCK_SCREENS.find(s => s.code === 'permission').label
  assert.equal(boxView({ friend: friendOf({ detail: label }), canOpen: false }).mode, 'away')
  assert.equal(RAW_STATUS.waiting.needsInput, true)
})

test('#6545 換一輪名單沒帶來源時不留舊值', () => {
  assert.equal(friendOf({ state_source: undefined }).stateEntry, undefined)
})
