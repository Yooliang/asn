import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { WEB_SESSIONS_TEXT, createWebSessions, newWebSessionsState, sessionsView } from '../../ui/lib/device/web-sessions.mjs'
import { AsnWebSessions } from '../../ui/parts/web-sessions.mjs'
import { makeWebSessionsApi } from '../../ui/lib/core/tauri.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { host as realHost, setHost, makeHost } from '../../ui/lib/core/host.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

globalThis.crypto ??= webcrypto

const NOW = Date.parse('2026-12-21T12:00:00Z')
const SELF = 'w_self0001'
const OTHER = 'w_other002'
const RAW = {
  sessions: [
    { node: SELF, browser: 'Chrome（Windows）', last_seen_at: '2026-12-21T11:59:30Z', signed_out_at: null, current: true },
    { node: OTHER, browser: 'Safari（iPhone）', last_seen_at: '2026-12-21T09:00:00Z', signed_out_at: null, current: false },
    { node: 'w_gone0003', browser: 'Firefox', last_seen_at: '2026-12-20T09:00:00Z', signed_out_at: '2026-12-20T10:00:00Z', current: false },
    { node: 'w_blank004', browser: '', last_seen_at: 'bad', signed_out_at: null },
    { browser: '沒有節點', signed_out_at: null },
  ],
}
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

function fakeApi({ raw = RAW, fail = {} } = {}) {
  const calls = []
  let list = raw
  const api = {
    list: async () => { calls.push(['list']); if (fail.list) throw fail.list; return list },
    logout: async node => { calls.push(['logout', node]); if (fail.logout) throw fail.logout; list = { sessions: list.sessions.filter(s => s.node !== node) }; return { ok: true, count: 1 } },
    logoutAll: async () => { calls.push(['logoutAll']); if (fail.logoutAll) throw fail.logoutAll; const n = list.sessions.filter(s => s.node && !s.signed_out_at).length; list = { sessions: [] }; return { ok: true, count: n } },
  }
  return { api, calls }
}
const flowOf = over => {
  const f = fakeApi(over)
  const state = newWebSessionsState()
  const logs = []
  return { ...f, state, logs, flow: createWebSessions({ state, api: f.api, log: (...a) => logs.push(a.join(' ')), now: () => NOW }) }
}

test('#4400 登入清單整理：只列還在登入的，缺節點的丟掉，沒有瀏覽器名稱寫不明、這個瀏覽器標出來', () => {
  const rows = sessionsView(RAW, NOW)
  assert.deepEqual(rows.map(r => [r.node, r.label, r.current]), [[SELF, 'Chrome（Windows）', true], [OTHER, 'Safari（iPhone）', false], ['w_blank004', WEB_SESSIONS_TEXT.unknownBrowser, false]])
  assert.equal(rows[0].lastText, WEB_SESSIONS_TEXT.lastSeen('不到 1 分鐘前'))
  assert.equal(rows[1].lastText, WEB_SESSIONS_TEXT.lastSeen('3 小時前'))
  assert.equal(rows[2].lastText, '')
  assert.deepEqual(sessionsView(null, NOW), [])
  assert.deepEqual(sessionsView({ sessions: 'x' }, NOW), [])
})

test('#4400 讀清單：成功就存、失敗白話提示並把原文寫進 log、處理中不重複讀', async () => {
  const ok = flowOf()
  assert.equal(await ok.flow.load(), true)
  assert.equal(ok.flow.view().length, 3)
  const bad = flowOf({ fail: { list: Object.assign(new Error('[auth:signed_out] 尚未登入，無法查看網頁登入'), { code: 'auth:signed_out' }) } })
  assert.equal(await bad.flow.load(), false)
  assert.equal(bad.state.error, '尚未登入，無法查看網頁登入')
  assert.match(bad.logs.join('\n'), /讀不到網頁登入清單.*尚未登入/)
  assert.equal(bad.state.busy, '')
  const quiet = flowOf({ fail: { list: new Error('') } })
  await quiet.flow.load()
  assert.ok(quiet.state.error.length > 0)
  const busy = flowOf()
  busy.state.busy = 'x'
  assert.equal(await busy.flow.load(), false)
  assert.deepEqual(busy.calls, [])
})

test('#4400 逐台登出：先問、問了才打、打完重讀並寫結果；沒問過或在忙就不動', async () => {
  const t = flowOf()
  await t.flow.load()
  assert.equal(await t.flow.logout(OTHER), false)
  assert.deepEqual(t.calls, [['list']])
  t.flow.ask(OTHER)
  assert.equal(t.state.ask, OTHER)
  t.flow.cancel()
  assert.equal(t.state.ask, '')
  t.flow.ask(OTHER)
  assert.equal(await t.flow.logout(OTHER), true)
  assert.deepEqual(t.calls, [['list'], ['logout', OTHER], ['list']])
  assert.equal(t.state.note, WEB_SESSIONS_TEXT.doneOne('Safari（iPhone）'))
  assert.deepEqual(t.flow.view().map(r => r.node), [SELF, 'w_blank004'])
  assert.equal(t.state.ask, '')
  t.flow.ask('w_blank004')
  t.state.busy = 'other'
  assert.equal(await t.flow.logout('w_blank004'), false)
})

test('#4400 逐台登出失敗：白話提示、原文進 log、問的狀態收掉、不重讀', async () => {
  const t = flowOf({ fail: { logout: new Error('這筆登入的資料不完整，請重新整理登入清單再試。') } })
  await t.flow.load()
  t.flow.ask(OTHER)
  assert.equal(await t.flow.logout(OTHER), false)
  assert.equal(t.state.error, '這筆登入的資料不完整，請重新整理登入清單再試。')
  assert.equal(t.state.ask, '')
  assert.equal(t.state.busy, '')
  assert.match(t.logs.join('\n'), /登出網頁沒成功/)
  assert.deepEqual(t.calls, [['list'], ['logout', OTHER]])
})

test('#4400 全部登出：問了才打、結果寫人數、清單變空；失敗不清清單', async () => {
  const t = flowOf()
  await t.flow.load()
  assert.equal(await t.flow.logoutAll(), false)
  t.flow.ask('*')
  assert.equal(await t.flow.logoutAll(), true)
  assert.equal(t.state.note, WEB_SESSIONS_TEXT.doneAll(3))
  assert.deepEqual(t.flow.view(), [])
  const f = flowOf({ fail: { logoutAll: new Error('') } })
  await f.flow.load()
  f.flow.ask('*')
  assert.equal(await f.flow.logoutAll(), false)
  assert.equal(f.flow.view().length, 3)
  assert.equal(WEB_SESSIONS_TEXT.doneAll(0), '目前沒有可以登出的網頁登入')
})

test('#4400 畫面：每一台列出來、這個瀏覽器沒有登出鈕、按了先出原位確認、確認後才打指令', async () => {
  const f = fakeApi()
  const m = mountComponent(AsnWebSessions, { api: f.api })
  try {
    await settle(m)
    assert.deepEqual(m.findAll('.ws-list .dv-row .dv-name').map(e => e.textContent.trim()), [`Chrome（Windows）${WEB_SESSIONS_TEXT.current}`, 'Safari（iPhone）', WEB_SESSIONS_TEXT.unknownBrowser])
    assert.equal(m.findAll('.ws-list .dv-row .ws-out').length, 2)
    assertNoEl(m.findAll('.ws-list .dv-row')[0], '.ws-out')
    assertNoEl(m, '.asn-confirm', '還沒按登出就不該有確認')
    await m.trigger(m.findAll('.ws-list .ws-out')[0], 'click')
    assert.match(m.find('.asn-confirm').textContent, /要登出「Safari（iPhone）」嗎？/)
    assert.deepEqual(f.calls, [['list']])
    await m.trigger(m.findByText('取消', '.asn-confirm button'), 'click')
    assertNoEl(m, '.asn-confirm')
    await m.trigger(m.findAll('.ws-list .ws-out')[0], 'click')
    await m.trigger(m.findByText(WEB_SESSIONS_TEXT.logout, '.asn-confirm button'), 'click')
    await settle(m)
    assert.deepEqual(f.calls, [['list'], ['logout', OTHER], ['list']])
    assert.deepEqual(m.findAll('.ws-list .dv-row .dv-name').length, 2)
    assert.equal(m.find('p.asn-status.k-ok').textContent.trim(), WEB_SESSIONS_TEXT.doneOne('Safari（iPhone）'))
    await m.trigger(m.find('.ws-all'), 'click')
    assert.equal(m.find('.asn-confirm').textContent.includes(WEB_SESSIONS_TEXT.askAll(true)), true)
    await m.trigger(m.findByText(WEB_SESSIONS_TEXT.logoutAll, '.asn-confirm button'), 'click')
    await settle(m)
    assert.equal(f.calls.filter(c => c[0] === 'logoutAll').length, 1)
    assert.equal(m.find('p.asn-status.k-empty').textContent.trim(), WEB_SESSIONS_TEXT.empty)
    assert.equal(m.find('.ws-actions .ws-all').disabled, true)
  } finally { m.unmount() }
})

test('#5856 窄版畫面：網頁登入每一列是設備列表的窄版列，名稱、最後使用、右側登出；沒有拖曳把手；按鈕組在清單上方', async () => {
  const f = fakeApi()
  const m = mountComponent(AsnWebSessions, { api: f.api, layout: 'stack' })
  try {
    await settle(m)
    assert.deepEqual(m.findAll('.m-dv-list.ws-list .m-dv-row .m-dv-rn b').map(e => e.textContent.trim()), [`Chrome（Windows）${WEB_SESSIONS_TEXT.current}`, 'Safari（iPhone）', WEB_SESSIONS_TEXT.unknownBrowser])
    assert.deepEqual(m.findAll('.ws-list .m-dv-row .m-dv-rs').map(e => e.textContent.startsWith('最後使用：')), [true, true, false])
    assert.equal(m.findAll('.ws-list .m-dv-row > .ws-out').length, 2)
    assertNoEl(m, '.ws-list .m-dv-grip')
    assertNoEl(m, '.ws-list .m-dv-detail')
    assert.equal(m.findAll('.ws-list .m-dv-row')[0].querySelectorAll('button').length, 0, '這個瀏覽器那列沒有任何按鈕')
    assert.deepEqual(m.findAll('.ws-actions > button').map(b => b.textContent.trim()), [WEB_SESSIONS_TEXT.refresh, WEB_SESSIONS_TEXT.logoutAll])
    await m.trigger(m.findAll('.ws-list .ws-out')[0], 'click')
    assert.match(m.find('.ws-list > li.ws-ask .asn-confirm').textContent, /要登出「Safari（iPhone）」嗎？/)
    assertNoEl(m, '.ws-list .m-dv-detail')
  } finally { m.unmount() }
})

test('#4400 畫面：讀不到時在區塊內講白話並留著重新整理；按重新整理會再讀', async () => {
  const f = fakeApi({ fail: { list: new Error('') } })
  const m = mountComponent(AsnWebSessions, { api: f.api })
  try {
    await settle(m)
    assert.ok(m.find('p.asn-status.k-fail').textContent.trim().length > 0)
    assertNoEl(m, '.ws-list')
    await m.trigger(m.find('.ws-refresh'), 'click')
    await settle(m)
    assert.equal(f.calls.length, 2)
  } finally { m.unmount() }
})

test('#4400 電腦與手機的包裝：三個指令名與參數照 Rust 端', async () => {
  const calls = []
  const api = makeWebSessionsApi(async (...a) => { calls.push(a); return {} })
  await api.list(); await api.logout(OTHER); await api.logoutAll()
  assert.deepEqual(calls, [['relay_device_web_sessions'], ['relay_device_web_logout', { node: OTHER }], ['relay_device_web_logout_all']])
})

function webRig(reply) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ action: u.searchParams.get('action'), method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => reply(u.searchParams.get('action')), text: async () => JSON.stringify(reply(u.searchParams.get('action'))) }
  }
  const store = new Map()
  const session = createWebSession({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) }, removeItem: k => { store.delete(k) } } })
  session.setToken('header.payload.secret-signature')
  const backend = createBackend({ base: 'https://relay.example/fn', session, fetchFn, log: () => {} })
  const host = createWebHost({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, backend, base: 'https://relay.example/fn', fetchFn })
  return { calls, host }
}

test('#4400 網頁版同一組包裝：清單打網頁清單、逐台打網頁逐台並帶節點、全部打網頁全部；節點格式不對在打之前就擋', async () => {
  const r = webRig(action => (action === 'web_sessions_list' ? RAW : { ok: true, count: 2 }))
  const api = makeWebSessionsApi((cmd, args) => r.host.invoke(cmd, args))
  assert.deepEqual((await api.list()).sessions.length, RAW.sessions.length)
  assert.deepEqual(await api.logout(OTHER), { ok: true, count: 2 })
  assert.deepEqual(await api.logoutAll(), { ok: true, count: 2 })
  assert.deepEqual(r.calls.map(c => [c.action, c.method]), [['web_sessions_list', 'GET'], ['web_logout_node', 'POST'], ['web_logout_all', 'POST']])
  assert.deepEqual(JSON.parse(r.calls[1].body), { node: OTHER })
  await assert.rejects(() => api.logout('壞 節點'))
  await assert.rejects(() => api.logout(undefined))
  assert.equal(r.calls.length, 3)
})

test('#4400 設備頁：有後端可以呼叫的畫面（電腦、手機、網頁）在設備清單下面列出網頁登入；沒有後端的不列也不打', async () => {
  const sent = []
  const fake = { core: { invoke: async (cmd, args) => { sent.push([cmd, args]); return cmd === 'relay_device_web_sessions' ? RAW : {} } } }
  const before = realHost
  setHost(makeHost(fake))
  const devs = [withIdentity({ key: 'G', label: '舊電腦', self: true, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [] })]
  try {
    setHost(makeHost(null))
    const none = mountComponent(SettingsPanel, { st: { devices: devs }, meAv: '', catKey: 'devices' })
    try {
      await settle(none)
      assertNoEl(none, '.ws-box')
    } finally { none.unmount() }
    assert.deepEqual(sent, [])
    setHost(makeHost(fake))
    const m = mountComponent(SettingsPanel, { st: { devices: devs }, meAv: '', catKey: 'devices' })
    try {
      await settle(m)
      assert.equal(m.findAll('.ws-box .ws-list .dv-row').length, 3)
      await m.trigger(m.findAll('.ws-box .ws-out')[0], 'click')
      await m.trigger(m.findByText(WEB_SESSIONS_TEXT.logout, '.ws-box .asn-confirm button'), 'click')
      await settle(m)
      assert.deepEqual(sent.filter(c => c[0] === 'relay_device_web_logout'), [['relay_device_web_logout', { node: OTHER }]])
    } finally { m.unmount() }
  } finally { setHost(before) }
})

test('#4400 網頁版後台失敗不把內部細節印到畫面：狀態碼、動作名、後台代號、英文例外、不是 JSON 的回應都換成白話，原文進 log', async () => {
  const cases = [
    ['400', 400, { error: 'bad_request' }],
    ['404', 404, { error: 'not_found' }],
    ['500', 500, { error: 'internal' }],
    ['不是 JSON', 502, null],
  ]
  for (const [name, status, json] of cases) {
    const calls = []
    const fetchFn = async url => {
      calls.push(new URL(url).searchParams.get('action'))
      return { ok: false, status, headers: { get: () => 'text/html' }, json: async () => { if (json === null) throw new SyntaxError('Unexpected token <'); return json }, text: async () => '' }
    }
    const store = new Map()
    const session = createWebSession({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) }, removeItem: k => { store.delete(k) } } })
    session.setToken('header.payload.secret-signature')
    const logs = []
    const backend = createBackend({ base: 'https://relay.example/fn', session, fetchFn, log: (...a) => logs.push(a.join(' ')) })
    const host = createWebHost({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, backend, base: 'https://relay.example/fn', fetchFn })
    const api = makeWebSessionsApi((cmd, args) => host.invoke(cmd, args))
    const state = newWebSessionsState()
    const flow = createWebSessions({ state, api, log: (...a) => logs.push(a.join(' ')) })
    await flow.load()
    assert.equal(state.error, WEB_SESSIONS_TEXT.readFailed, name)
    state.raw = RAW
    flow.ask(OTHER)
    await flow.logout(OTHER)
    assert.equal(state.error, WEB_SESSIONS_TEXT.failed, name)
    assert.doesNotMatch(state.error, /HTTP|web_|bad_request|internal|not_found|\d{3}/, name)
    assert.ok(logs.join('\n').includes(String(status)), `${name} 原文要進 log`)
  }
})

test('#4400 錯誤白話：中文說明照樣顯示，夾英文代號或狀態碼的中文也不放過，英文例外與空字串換成預設句', async () => {
  const cases = [
    [new Error('尚未登入，請先登入'), '尚未登入，請先登入'],
    [new Error('連線失敗：連不上 ASN，請檢查網路'), '連線失敗：連不上 ASN，請檢查網路'],
    [new Error('網頁版不能做這件事'), '網頁版不能做這件事'],
    [new Error('web_logout_node HTTP 500 internal'), 'X'],
    [new Error('登出失敗 HTTP 500'), 'X'],
    [new Error('登出失敗 [auth:bad_request]'), 'X'],
    [new Error('登出失敗 [cloud2:retry3]'), 'X'],
    [new Error('登出失敗 HTTP 錯誤'), 'X'],
    [new Error('web_sessions_list HTTP 500 boom'), 'X'],
    [new Error('登出失敗 web_logout_node'), 'X'],
    [new TypeError('Failed to fetch'), 'X'],
    [new Error('登出失敗 TypeError'), 'X'],
    ['Network request failed', 'X'],
    [new Error(''), 'X'],
    [{}, 'X'],
  ]
  for (const [e, want] of cases) {
    const t = flowOf({ fail: { logout: e } })
    await t.flow.load()
    t.flow.ask(OTHER)
    t.state.raw = RAW
    await t.flow.logout(OTHER)
    assert.equal(t.state.error, want === 'X' ? WEB_SESSIONS_TEXT.failed : want, String(e?.message ?? e))
  }
})

test('#4400 網頁版設備頁：沒有節點（空字串）的自己那一台不算已選中，進來是清單、清單下面有網頁登入', async () => {
  const sent = []
  const fake = { core: { invoke: async cmd => { sent.push(cmd); return cmd === 'relay_device_web_sessions' ? RAW : {} } } }
  const before = realHost
  setHost(makeHost(fake))
  const devs = [withIdentity({ key: '', label: '這個瀏覽器', self: true, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [] })]
  try {
    const m = mountComponent(SettingsPanel, { st: { devices: devs }, meAv: '', catKey: 'devices', dev: '' })
    try {
      await settle(m)
      assert.equal(m.findAll('.ws-box .ws-list .dv-row').length, 3)
      assertNoEl(m, '.dv-tabs')
      assert.equal(m.findAll('.dv-list:not(.ws-list) .dv-row:not(.dv-plain)').length, 1)
    } finally { m.unmount() }
  } finally { setHost(before) }
})
