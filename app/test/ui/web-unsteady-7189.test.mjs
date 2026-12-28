import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createWebLogin, RENEW_RETRY_MS, SIGNED_OUT_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { accountOfToken, createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebServices } from '../../ui/lib/web/web-services.mjs'
import { BELL_JOIN_WAIT_MS, BELL_MAX_FAILURES, createBell } from '../../ui/lib/web/web-bell.mjs'
import { createCredentialStore, CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { browserPage } from '../../ui/shells/web-page.mjs'

globalThis.crypto ??= webcrypto

const BASE = 'https://relay.example.test'
const HOUR = 3600 * 1000
const START = 10 * HOUR
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const tokenOf = claims => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const JIA = tokenOf({ sub: 'u-jia', email: 'jia@example.test' })
const JIA_NEW = tokenOf({ sub: 'u-jia', email: 'jia@example.test', n: 2 })
const YI = tokenOf({ sub: 'u-yi', email: 'yi@example.test' })
const offline = async () => { throw new TypeError('Failed to fetch') }
const status = code => async () => ({ status: code, json: async () => ({}) })
const renewed = access => async () => ({ status: 200, json: async () => ({ access_token: access, refresh_token: 'RT2', expires_in: 3600 }) })
const settle = async (n = 20) => { for (let i = 0; i < n; i += 1) await Promise.resolve() }

function rig({ fetchFn = offline, expiresAt = START - HOUR, access = JIA } = {}) {
  const local = memory()
  const state = { now: START, reloads: 0, tokenCalls: [], sent: [], fetchFn }
  const now = () => state.now
  const session = createWebSession({ storage: local })
  const store = createCredentialStore({ storage: local, now })
  const page = { session: memory(), search: () => '', clean: () => {}, reload: () => { state.reloads += 1 } }
  const hooks = {}
  const backend = createBackend({ base: BASE, session, log: () => {}, prepare: () => hooks.login?.prepare(), onSignedOut: () => hooks.login?.expireFromBackend(), fetchFn: async (_u, init) => { state.sent.push(init.headers['x-asn-user']); return { ok: true, status: 200, text: async () => '{"members":[]}' } } })
  const login = createWebLogin({ session, store, base: BASE, anon: 'anon', page, backend, now, log: () => {}, locks: { request: (_n, fn) => fn() }, timers: { setTimeout: () => 1, clearTimeout: () => {} }, fetchFn: (u, init) => { state.tokenCalls.push(init); return state.fetchFn(u, init) } })
  hooks.login = login
  store.save({ access, refresh: 'RT', expiresAt })
  const otherTab = c => { if (c) store.save({ access: c, refresh: 'RT9', expiresAt: START + HOUR }); else store.clear(); login.storageChanged({ key: CREDENTIAL_KEY, newValue: local.getItem(CREDENTIAL_KEY) }) }
  return { login, session, store, backend, state, otherTab }
}

for (const [name, fetchFn] of [['沒網路', offline], ['登入伺服器回 503', status(503)]]) {
  test(`#7189 打開時憑證過期、${name}：登入留著，請求回連不上，不拿過期憑證去問後台`, async () => {
    const r = rig({ fetchFn })
    await r.login.boot()
    assert.equal(r.login.status().signed_in, true)
    assert.equal(r.login.status().email, 'jia@example.test')
    await assert.rejects(() => r.backend.call('list'), /連線失敗：連不上 ASN，請檢查網路/)
    assert.deepEqual(r.state.sent, [])
    assert.equal(r.store.load().access, JIA)
    r.state.fetchFn = renewed(JIA_NEW)
    r.login.networkBack()
    await r.backend.call('list')
    assert.deepEqual(r.state.sent, [`Bearer ${JIA_NEW}`])
  })
}

test('#7189 換憑證被拒絕：照舊回登入畫面，憑證清掉', async () => {
  for (const code of [400, 401, 403]) {
    const r = rig({ fetchFn: async () => ({ status: code, json: async () => ({ error_code: 'session_not_found' }) }) })
    await r.login.boot()
    assert.equal(r.login.status().signed_in, false)
    assert.equal(r.store.load(), null)
  }
})

test('#7189 憑證還沒過期只是快到期：換不到新的也照樣用現在這張', async () => {
  const r = rig({ expiresAt: START + 30_000 })
  await r.login.boot()
  await r.backend.call('list')
  assert.deepEqual(r.state.sent, [`Bearer ${JIA}`])
})

test('#7189 換憑證：好幾個請求同時來只問一次、有時間上限；失敗後隔幾秒才再試', async () => {
  const r = rig()
  await r.login.boot()
  assert.ok(r.state.tokenCalls[0].signal instanceof AbortSignal)
  await assert.rejects(() => r.backend.call('list'))
  assert.equal(r.state.tokenCalls.length, 1)
  r.state.now += RENEW_RETRY_MS
  await Promise.allSettled(['list', 'inbox', 'room_list'].map(a => r.backend.call(a)))
  assert.equal(r.state.tokenCalls.length, 2)
})

test('#7189 另一個分頁登出：這個分頁馬上回登入畫面並說明', async () => {
  const r = rig({ expiresAt: START + HOUR })
  await r.login.boot()
  r.otherTab(null)
  assert.deepEqual([r.login.status().signed_in, r.login.status().reason, r.state.reloads], [false, SIGNED_OUT_NOTICE, 0])
  r.otherTab(YI)
  assert.equal(r.state.reloads, 1, '停在登入畫面時，另一個分頁登入了就重新載入')
})

test('#7189 另一個分頁換了帳號就重新載入；同一個帳號換新憑證或只更新使用時間不重新載入', async () => {
  const r = rig({ expiresAt: START + HOUR })
  await r.login.boot()
  r.otherTab(JIA)
  assert.deepEqual([r.state.reloads, r.session.token()], [0, JIA])
  r.otherTab(JIA_NEW)
  assert.deepEqual([r.state.reloads, r.session.token()], [0, JIA_NEW])
  r.login.storageChanged({ key: 'asnSkin', newValue: 'x' })
  assert.equal(r.login.status().signed_in, true)
  r.otherTab(YI)
  assert.deepEqual([r.state.reloads, r.session.token()], [1, JIA_NEW], '重新載入之前不換成別人的憑證')
})

test('#7189 沒收到別的分頁的通知：請求前、換憑證後發現帳號不同，也重新載入，不用別人的憑證送出', async () => {
  const r = rig({ expiresAt: START + HOUR })
  await r.login.boot()
  r.store.save({ access: YI, refresh: 'RT9', expiresAt: START + HOUR })
  await assert.rejects(() => r.backend.call('send', { body: {} }))
  assert.deepEqual([r.state.reloads, r.state.sent], [1, []])
  const late = rig({ expiresAt: START + 30_000, fetchFn: renewed(YI) })
  late.state.fetchFn = offline
  await late.login.boot()
  late.state.now += 60_000
  late.state.fetchFn = renewed(YI)
  await assert.rejects(() => late.backend.call('send', { body: {} }))
  assert.deepEqual([late.state.reloads, late.state.sent, late.session.token()], [1, [], JIA])
})

test('#7189 帳號看 sub，沒有才看信箱；不是憑證格式回空字串', () => {
  assert.equal(accountOfToken(JIA), 'u-jia')
  assert.equal(accountOfToken(tokenOf({ email: 'a@example.test' })), 'a@example.test')
  assert.equal(accountOfToken('AT'), '')
})

class FakeSocket {
  static all = []
  constructor() { this.sent = []; this.closed = false; FakeSocket.all.push(this) }
  send(x) { this.sent.push(JSON.parse(x).event) }
  close() { this.closed = true }
  join() { this.onopen(); this.onmessage({ data: JSON.stringify({ event: 'phx_reply', topic: 'realtime:bell-x', payload: { status: 'ok' } }) }) }
}

function bellRig() {
  FakeSocket.all = []
  const rings = [], timers = new Map(), waits = new Map(), beats = [], down = []
  let n = 0
  const bellDeps = { makeSocket: () => new FakeSocket(), setTimer: (fn, ms) => { if (ms === BELL_JOIN_WAIT_MS) { waits.set(++n, fn); return n } timers.set(++n, fn); return n }, clearTimer: t => { timers.delete(t); waits.delete(t) }, setBeat: fn => { beats.push(fn); return beats.length }, clearBeat: () => {}, log: () => {} }
  const state = { asks: 0, gate: null }
  const backend = { call: async () => { state.asks += 1; if (state.gate) await state.gate; return { bell_topic: 'bell-x' } }, ping: async () => {} }
  const fire = () => { const [[k, fn]] = timers; timers.delete(k); fn() }
  return { rings, timers, waits, beats, down, bellDeps, backend, state, fire, emit: (_e, p) => rings.push(p.kind), last: () => FakeSocket.all.at(-1) }
}

test('#7189 門鈴連上就補收信；斷線後重新連上，名單和群組也一起補', async () => {
  const r = bellRig()
  const bell = createBell({ backend: r.backend, base: BASE, anon: 'a', emit: r.emit, onDown: () => {}, ...r.bellDeps })
  bell.start(); await settle(); r.last().join()
  assert.deepEqual(r.rings, ['mail'])
  r.last().onclose(); r.fire(); await settle(); r.last().join()
  assert.deepEqual(r.rings, ['mail', null])
  bell.stop()
})

test('#7189 兩次心跳之間沒有任何回應就重新連線；有回應就不動', async () => {
  const r = bellRig()
  const bell = createBell({ backend: r.backend, base: BASE, anon: 'a', emit: r.emit, onDown: () => {}, ...r.bellDeps })
  bell.start(); await settle()
  const s = r.last(); s.join()
  r.beats[0](); s.onmessage({ data: JSON.stringify({ event: 'phx_reply', topic: 'phoenix', payload: { status: 'ok' } }) }); r.beats[0]()
  assert.equal(s.closed, false)
  r.beats[0]()
  assert.deepEqual([s.closed, r.timers.size], [true, 1])
  bell.stop()
})

test('#7611 連線開了、後台一直沒說接通：等十五秒就當作連不上，照退避重連；接通之後不會再被切掉', async () => {
  const r = bellRig()
  const bell = createBell({ backend: r.backend, base: BASE, anon: 'a', emit: r.emit, onDown: n => r.down.push(n), ...r.bellDeps })
  bell.start(); await settle()
  for (let i = 1; i <= BELL_MAX_FAILURES; i += 1) {
    const s = r.last(); s.onopen()
    const [[k, late]] = r.waits; r.waits.delete(k); late()
    assert.deepEqual([s.closed, r.waits.size], [true, 0])
    if (r.timers.size) r.fire()
    await settle(40)
  }
  assert.deepEqual(r.down, [BELL_MAX_FAILURES], '一直接不通，最後要跟使用者說')
  bell.reconnect(); await settle(); r.last().join()
  assert.equal(r.waits.size, 0)
  bell.stop()
})

test('#7189 網路回來馬上重連，不等原本的間隔；連線中再叫一次也只留一條；登出後不連', async () => {
  const r = bellRig()
  const session = createWebSession({ storage: memory() })
  const on = {}
  const win = { addEventListener: (e, fn) => { on[e] = fn }, removeEventListener: () => {} }
  createWebServices({ backend: r.backend, session, base: BASE, anon: 'a', version: '1', screen: { visible: () => true, onVisibility: () => {} }, emit: r.emit, win, notice: { show: () => r.down.push(1), hide: () => {} }, bellDeps: r.bellDeps })
  on.online(); await settle()
  assert.equal(FakeSocket.all.length, 0)
  session.setToken(JIA)
  try {
    await settle(); r.last().join(); r.last().onclose()
    assert.deepEqual([FakeSocket.all.length, r.timers.size], [1, 1])
    let open
    r.state.gate = new Promise(res => { open = res })
    on.online(); on.online(); open(); await settle(40)
    assert.deepEqual([FakeSocket.all.length, r.timers.size], [2, 0])
    r.state.gate = null
    const giveUp = async () => { for (let i = 0; i < BELL_MAX_FAILURES; i += 1) { r.last().onclose(); if (r.timers.size) r.fire(); await settle(40) } }
    await giveUp()
    assert.equal(r.down.length, 1)
    const before = FakeSocket.all.length
    on.online(); await settle(40)
    assert.equal(FakeSocket.all.length, before + 1, '放棄之後網路回來也會再連')
    await giveUp()
    assert.equal(r.down.length, 2)
  } finally { session.clearToken() }
  const n = FakeSocket.all.length
  on.online(); await settle(40)
  assert.equal(FakeSocket.all.length, n)
})

test('#7189 網頁外殼把別的分頁的變化、網路回來、重新載入接到瀏覽器', () => {
  const seen = []
  const page = browserPage({ location: { reload: () => seen.push('reload') }, addEventListener: (e, fn) => seen.push([e, fn]) })
  const a = () => {}, b = () => {}
  page.onStorage(a); page.onOnline(b); page.reload()
  assert.deepEqual(seen, [['storage', a], ['online', b], 'reload'])
})
