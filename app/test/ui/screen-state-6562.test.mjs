import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { waitsChoice, waitsYou } from '../../ui/lib/notice/ask-box.mjs'
import { overlayLocal } from '../../ui/lib/partner/local-status.mjs'
import { PARTNER_STATES, STATE_SOURCES, STATE_TO_SCREEN, liveScreenOf } from '../../ui/lib/partner/partner-state.mjs'
import { RAW_STATUS, SCREEN_STATUS, screenStatusOf } from '../../ui/lib/partner/partner-status.mjs'
import { overlayPresence } from '../../ui/lib/partner/presence-status.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'

const NOW = Date.parse('2026-12-24T10:00:00Z')
const PID = 'p_44444444444444444444'
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const labelOf = code => STUCK_SCREENS.find(s => s.code === code).label
const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

const agent = (over = {}) => ({ name: 'T-丁', status: 'busy', cwd_label: 'proj', engine: 'claude', partner_id: PID, ...over })
const claude = (over = {}) => agent({ state_source: 'claude-plugin', ...over })
const members = (a, node = 'B') => [{ id: node, name: '那台', agents: [a] }]
const rowOf = a => buildFriends(members(a), { selfNode: 'A', selfName: 'A-ASN', now: NOW })[0]
const inMap = f => new Map([[f.id, { ...f, backendStatus: f.status, backendNeedsInput: f.needsInput }]])
const viaPresence = (a, code) => { const f = rowOf(a); return (overlayPresence(inMap(f), 'A', { joined: true, by_node: { B: { [PID]: code } } }, NOW) ?? inMap(f)).get(f.id) }
const viaLocal = (listed, local) => {
  const f = buildFriends(members(listed, 'A'), { selfNode: 'A', selfName: 'A-ASN', now: NOW })[0]
  return (overlayLocal(inMap(f), 'A', [{ name: listed.name, elevated: false, context_pct: null, ...local }], new Map([[f.id, 'proj']]), new Set(), NOW) ?? inMap(f)).get(f.id)
}
const brief = f => [f.status, f.needsInput]

test('#6562 契約的每一種狀態都有對應的畫面狀態；擋住的那一種用它自己帶的畫面狀態', () => {
  assert.deepEqual(Object.keys(STATE_TO_SCREEN).sort(), PARTNER_STATES.filter(s => s !== 'held').sort())
  for (const screen of Object.values(STATE_TO_SCREEN)) assert.ok(own(SCREEN_STATUS, screen), screen)
})

test('#6562 沒有來源的條目：每一種原始狀態的結果跟改之前一樣，也不多帶欄位', () => {
  for (const status of [...Object.keys(RAW_STATUS), '', null, undefined, '怪東西']) {
    for (const detail of [undefined, labelOf('usage_limit'), labelOf('login'), labelOf('permission'), '背景工作 2 件']) {
      const f = rowOf(agent({ status, detail }))
      assert.deepEqual(brief(f), [screenStatusOf(status), RAW_STATUS[status]?.needsInput === true], `${status} ${detail}`)
      assert.equal(f.psm, detail ? `proj・${detail}` : 'proj')
      assert.equal(own(f, 'stateEntry'), false)
    }
  }
  assert.deepEqual(brief(rowOf(agent({ status: 'busy', state_source: 'claude-screen-2' }))), ['busy', false], '沒登記的來源也照舊')
})

test('#6562 有來源、沒有卡住的畫面：來源報得出的狀態跟改之前一樣，報不出的顯示狀態不明', () => {
  const changed = []
  for (const state_source of Object.keys(STATE_SOURCES)) {
    for (const status of ['idle', 'busy', 'waiting', 'unknown', 'login-required', 'quota', 'limit', 'stopped']) {
      const after = liveScreenOf(agent({ state_source, status }), NOW).status
      if (after === screenStatusOf(status)) continue
      assert.equal(after, 'unknown', `${state_source} ${status}`)
      changed.push(`${state_source}:${status}`)
    }
  }
  for (const kept of ['claude-plugin:idle', 'claude-plugin:busy', 'claude-plugin:waiting', 'claude-session:idle', 'claude-session:busy', 'claude-session:waiting', 'codex-app-server:idle', 'codex-app-server:busy', 'codex-app-server:unknown', 'codex-app-server:limit', 'codex-app-server:login-required', 'muse-heartbeat:idle', 'muse-heartbeat:busy', 'muse-heartbeat:waiting']) assert.ok(!changed.includes(kept), kept)
})

test('#6562 讀不到狀態的條目顯示狀態不明，不當成線上', () => {
  assert.equal(rowOf(agent({ engine: 'codex', state_source: 'codex-app-server', status: 'unknown' })).status, 'unknown')
  assert.equal(rowOf(claude({ state_source: 'claude-session', status: null })).status, 'unknown')
  const said = rowOf(claude({ state_source: 'claude-session', status: null, detail: '狀態不明' }))
  assert.deepEqual([said.status, said.psm], ['unknown', 'proj'], '狀態字寫過的，個人訊息不重複')
})

test('#6562 停在額度畫面：狀態是額度用完、手不舉、個人訊息不重複', () => {
  for (const status of ['idle', 'busy']) {
    for (const f of [rowOf(claude({ status, detail: labelOf('usage_limit') })), viaLocal(claude({ status }), { status, detail: labelOf('usage_limit'), state_source: 'claude-plugin' })]) {
      assert.deepEqual([...brief(f), f.psm, waitsYou(f)], ['quota', false, 'proj', false], status)
    }
  }
})

test('#6562 停在登入畫面：狀態是要重新登入，照樣算在等你處理', () => {
  for (const code of ['login', 'login_code']) {
    const f = rowOf(claude({ status: 'idle', detail: labelOf(code) }))
    assert.deepEqual([...brief(f), waitsYou(f)], ['login-required', false, true], code)
    assert.ok(f.psm.endsWith(labelOf(code)), '說明要留著，舉手與名單靠它認')
  }
})

test('#6562 停在權限框：外掛還寫忙碌也算等你，狀態暫離、手會舉、說明留著', () => {
  const detail = labelOf('permission')
  for (const f of [rowOf(claude({ detail })), viaLocal(claude(), { status: 'busy', detail, state_source: 'claude-plugin' }), viaPresence(claude({ detail }), 'b')]) {
    assert.deepEqual([...brief(f), waitsChoice(f), f.psm], ['away', true, true, `proj・${detail}`])
  }
})

test('#6562 即時忙閒：照舊換忙閒，換不掉額度用完、要重新登入與等你回答', () => {
  for (const [code, want] of [['b', ['busy', false]], ['i', ['online', false]], ['w', ['away', true]]]) {
    assert.deepEqual(brief(viaPresence(agent({ status: 'busy' }), code)), want, `沒有來源 ${code}`)
    assert.deepEqual(brief(viaPresence(claude({ status: 'busy' }), code)), want, `有來源 ${code}`)
  }
  assert.equal(viaPresence(claude({ detail: labelOf('usage_limit') }), 'i').status, 'quota')
  assert.equal(viaPresence(claude({ detail: labelOf('login') }), 'i').status, 'login-required')
})

test('#6562 忙碌很久沒進度：在字表有「可能停滯」之前照忙碌顯示，不會變成狀態不明', () => {
  assert.deepEqual(brief(rowOf(claude({ progress_at: NOW - 60 * 60_000 }))), ['busy', false])
  assert.equal(STATE_TO_SCREEN.maybe_stuck, 'busy')
})

test('#6562 離線、封存、等待認出、程式條目：跟改之前一樣，不進契約', () => {
  const off = buildFriends([{ id: 'B', agents: [], offline_agents: [claude({ detail: labelOf('usage_limit') })] }], { selfNode: 'A', selfName: 'A-ASN', now: NOW })[0]
  assert.deepEqual([...brief(off), off.psm, own(off, 'stateEntry')], ['offline', false, `proj・${labelOf('usage_limit')}`, false])
  const proc = buildFriends([{ id: 'B', agents: [{ name: 'claude #12', kind: 'process', status: 'running', engine: 'claude' }] }], { selfNode: 'A', selfName: 'A-ASN', now: NOW })[0]
  assert.deepEqual([...brief(proc), own(proc, 'stateEntry')], ['running', false, false])
})

test('#6562 本機讀視窗的命令帶狀態來源：少了它，這台電腦的夥伴每兩秒就被蓋回舊算法', () => {
  assert.ok(read('../../src-tauri/src/lib/partner_cmds.rs').includes('"state_source": bridge::engines::state_source_of(w)'))
})

const memStore = () => { let d = null; return { load: async () => d, save: async x => { d = x } } }
async function coreWith(lists, locals) {
  let i = 0
  const transport = { list: async () => ({ members: members(lists[Math.min(i++, lists.length - 1)], 'A') }), inbox: async () => ({ messages: [] }), ack: async () => {}, localWindows: async () => locals.now }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'A', windowName: 'A-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  const logins = []
  core.on('notify', n => { if (n.kind === 'login') logins.push(n.friend.agent) })
  const refresh = async () => { await core.refreshRoster(); await new Promise(r => setImmediate(r)) }
  return { core, logins, refresh, one: () => [...core.friends.values()].find(f => f.partnerId === PID) }
}

test('#6562 後台還沒帶來源：這台電腦的夥伴停在登入畫面，每次重拉名單都不跳「已經登入」', async () => {
  const detail = labelOf('login')
  const locals = { now: [{ name: 'T-丁', status: 'idle', detail, context_pct: null, elevated: false, state_source: 'claude-plugin' }] }
  const { logins, refresh, one, core } = await coreWith([agent({ status: 'idle', detail })], locals)
  for (let n = 0; n < 4; n++) { await refresh(); assert.equal(one().status, 'login-required') }
  assert.deepEqual(logins, [])
  await core.stop()
})

test('#6562 後台帶來源：登入好了跳一次「已經登入」，本機先讀到也不漏；額度恢復不跳', async () => {
  const at = detail => [{ name: 'T-丁', status: 'idle', detail, context_pct: null, elevated: false, state_source: 'claude-plugin' }]
  for (const [code, want] of [['login', ['T-丁']], ['usage_limit', []]]) {
    const locals = { now: at(labelOf(code)) }
    const { logins, refresh, one, core } = await coreWith([claude({ status: 'idle', detail: labelOf(code) }), claude({ status: 'idle' })], locals)
    await refresh()
    assert.notEqual(one().status, 'online')
    locals.now = at(null)
    await core.refreshLocal()
    assert.equal(one().status, 'online', '本機先讀到恢復')
    await refresh()
    await refresh()
    assert.deepEqual(logins, want, code)
    await core.stop()
  }
})

test('#6562 後台這次沒帶來源：不沿用上一輪記住的來源', async () => {
  const { refresh, one, core } = await coreWith([claude({ detail: labelOf('permission') }), agent()], { now: undefined })
  await refresh()
  assert.equal(one().stateEntry.state_source, 'claude-plugin')
  await refresh()
  assert.equal(one().stateEntry, null)
  await core.stop()
})
