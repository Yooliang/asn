import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffLogin, LIFF_LOGIN_ACTION, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createLiffHost, LIFF_BACKEND_COMMANDS, LIFF_COMMANDS, LIFF_GROUP_ACTIONS, LIFF_UNUSABLE_EVENT } from '../../ui/lib/liff/liff-host.mjs'
import { WEB_DEVICE_HEADER, signedOutError } from '../../ui/lib/web/web-backend.mjs'
import { WEB_BACKEND_COMMANDS, WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { WEB_UNSUPPORTED_CODE } from '../../ui/lib/web/web-errors.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const DEVICE = 'D'.repeat(32)
const ID_TOKEN = 'aaaaaaaa.bbbbbbbb.cccccccc'

const fakeSession = () => {
  let token = ''
  return { deviceId: () => DEVICE, token: () => token, signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } }
}

const fakeSdk = ({ loggedIn = true, idToken = ID_TOKEN, exp = Infinity, initFails = false, inClient = false } = {}) => {
  const calls = []
  return {
    calls,
    init: async opts => { calls.push(['init', opts]); if (initFails) throw new Error('boom') },
    isLoggedIn: () => loggedIn,
    isInClient: () => inClient,
    login: () => { calls.push(['login']) },
    logout: () => { calls.push(['logout']) },
    getIDToken: () => { calls.push(['getIDToken']); return idToken },
    getDecodedIDToken: () => ({ exp }),
  }
}

const fakeFetch = replies => {
  const seen = []
  const fn = async (url, init) => {
    seen.push({ url, init })
    const r = replies.shift() ?? { status: 200, body: { access_token: 'tok' } }
    if (r.throws) throw Object.assign(new Error('net'), { name: 'TypeError' })
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body }
  }
  return { fn, seen }
}

const quiet = () => {}

test('#4409 LINE 登入：初始化後拿 ID token 換 ASN 憑證，帶網頁設備標頭，存進這一份登入', async () => {
  const sdk = fakeSdk()
  const session = fakeSession()
  const f = fakeFetch([{ status: 200, body: { access_token: 'tok-1', refresh_token: 'r' } }])
  const login = createLiffLogin({ sdk, liffId: '1234567-abcdefgh', base: `${BASE}/`, session, fetchFn: f.fn, log: quiet })
  assert.deepEqual(await login.boot(), { ok: true })
  assert.deepEqual(sdk.calls[0], ['init', { liffId: '1234567-abcdefgh' }])
  assert.equal(f.seen.length, 1)
  assert.equal(f.seen[0].url, `${BASE}?action=${LIFF_LOGIN_ACTION}`)
  assert.equal(f.seen[0].init.method, 'POST')
  assert.equal(f.seen[0].init.headers[WEB_DEVICE_HEADER], DEVICE)
  assert.deepEqual(JSON.parse(f.seen[0].init.body), { id_token: ID_TOKEN })
  assert.equal(session.token(), 'tok-1')
  assert.equal(login.boot(), login.boot(), '開機只跑一次')
})

test('#4409 LINE 登入：還沒登入 LINE 就交給 SDK 登入，不去換憑證', async () => {
  const sdk = fakeSdk({ loggedIn: false })
  const f = fakeFetch([])
  const login = createLiffLogin({ sdk, liffId: 'x', base: BASE, session: fakeSession(), fetchFn: f.fn, here: () => '', log: quiet })
  assert.deepEqual(await login.boot(), { ok: false, reason: 'redirecting' })
  assert.ok(sdk.calls.some(c => c[0] === 'login'))
  assert.equal(f.seen.length, 0)
})

test('#4409 LINE 登入：換不到憑證講白話、原文進記錄，憑證不留', async () => {
  const cases = [
    [{ status: 401, body: { error: 'unauthorized' } }, 'noToken'],
    [{ status: 403, body: { error: 'forbidden' } }, 'unusable'],
    [{ status: 429, body: { error: 'rate_limited' } }, 'busy'],
    [{ status: 503, body: { error: 'line_unavailable' } }, 'busy'],
    [{ throws: true }, 'offline'],
    [{ status: 200, body: {} }, 'unusable'],
  ]
  for (const [reply, reason] of cases) {
    const logs = []
    const session = fakeSession()
    const login = createLiffLogin({ sdk: fakeSdk(), liffId: 'x', base: BASE, session, fetchFn: fakeFetch([reply]).fn, log: (...a) => logs.push(a.join(' ')) })
    const out = await login.boot()
    assert.deepEqual(out, { ok: false, reason }, JSON.stringify(reply))
    assert.equal(login.failure(), reason)
    assert.ok(LIFF_TEXT[reason], `${reason} 要有白話`)
    assert.equal(session.signedIn(), false)
    assert.ok(logs.some(l => l.includes('LINE 登入沒完成')), '原文要進記錄')
  }
  const noToken = createLiffLogin({ sdk: fakeSdk({ idToken: null }), liffId: 'x', base: BASE, session: fakeSession(), fetchFn: fakeFetch([]).fn, log: quiet })
  assert.deepEqual(await noToken.boot(), { ok: false, reason: 'noToken' })
  const broken = createLiffLogin({ sdk: fakeSdk({ initFails: true }), liffId: 'x', base: BASE, session: fakeSession(), fetchFn: fakeFetch([]).fn, log: quiet })
  assert.deepEqual(await broken.boot(), { ok: false, reason: 'unusable' })
})

test('#4409 LINE 登入：重新換證同時只跑一次；ID token 過期就交給 SDK 重新登入，不拿舊的去換', async () => {
  const f = fakeFetch([{ status: 200, body: { access_token: 'a' } }, { status: 200, body: { access_token: 'b' } }])
  const session = fakeSession()
  const login = createLiffLogin({ sdk: fakeSdk(), liffId: 'x', base: BASE, session, fetchFn: f.fn, here: () => '', log: quiet })
  await login.boot()
  const [x, y] = await Promise.all([login.renew(), login.renew()])
  assert.deepEqual(x, { ok: true })
  assert.equal(x, y)
  assert.equal(f.seen.length, 2)
  assert.equal(session.token(), 'b')
  const old = fakeSdk({ exp: 1 })
  const g = fakeFetch([{ status: 200, body: { access_token: 'a' } }])
  let clock = 0
  const late = createLiffLogin({ sdk: old, liffId: 'x', base: BASE, session: fakeSession(), fetchFn: g.fn, now: () => clock, here: () => '', log: quiet })
  await late.boot()
  clock = 5000
  assert.deepEqual(await late.renew(), { ok: false, reason: 'redirecting' })
  assert.equal(g.seen.length, 1)
  assert.ok(old.calls.some(c => c[0] === 'login'))
})

const REFUSED = { status: 401, body: { error: 'unauthorized' } }

test('#4409 LINE 登入：在 LINE 裡 ID token 過期時重新載入頁面拿新的，不呼叫 SDK 登入（LINE 裡不能用）；開機就過期不重載', async () => {
  const sdk = fakeSdk({ exp: 1, inClient: true })
  const f = fakeFetch([REFUSED])
  let reloads = 0
  const login = createLiffLogin({ sdk, liffId: 'x', base: BASE, session: fakeSession(), fetchFn: f.fn, now: () => 5000, reload: () => { reloads++ }, here: () => '', log: quiet })
  assert.deepEqual(await login.boot(), { ok: false, reason: 'noToken' })
  assert.equal(reloads, 0)
  assert.deepEqual(await login.renew(), { ok: false, reason: 'redirecting' })
  assert.equal(reloads, 1)
  assert.equal(f.seen.length, 1)
  assert.ok(!sdk.calls.some(c => c[0] === 'login'))
  const outside = fakeSdk({ exp: 1 })
  const g = fakeFetch([REFUSED])
  const browser = createLiffLogin({ sdk: outside, liffId: 'x', base: BASE, session: fakeSession(), fetchFn: g.fn, now: () => 5000, reload: () => { reloads++ }, here: () => '', log: quiet })
  assert.deepEqual(await browser.boot(), { ok: false, reason: 'redirecting' })
  assert.equal(outside.calls.filter(c => c[0] === 'login').length, 1, '外部瀏覽器開機時後台說過期，就重新登入一次')
  assert.equal(reloads, 1)
})

const fakeBackend = script => {
  const seen = []
  return {
    seen,
    call: async (action, options) => {
      seen.push({ action, options })
      const next = script.shift()
      if (next instanceof Error) throw next
      return next ?? { ok: true }
    },
  }
}

const fakeLogin = results => ({ calls: 0, renew() { this.calls++; return Promise.resolve(results.shift() ?? { ok: false, reason: 'unusable' }) } })

test('#4409 LIFF 主機：只放會員動作，其他指令一律回不支援、不碰後台', async () => {
  const backend = fakeBackend([])
  const host = createLiffHost({ backend, login: fakeLogin([]) })
  assert.deepEqual([...LIFF_COMMANDS].sort(), ['open_link', 'relay_attachment_fetch', 'relay_attachment_save', 'relay_group', 'relay_room_post', 'relay_room_read', 'relay_rooms', 'relay_send_attachment'])
  const others = [...WEB_SUPPORTED_COMMANDS, ...WEB_UNSUPPORTED_COMMANDS].filter(c => !LIFF_COMMANDS.includes(c))
  assert.ok(others.length > 100)
  for (const cmd of others) await assert.rejects(host.invoke(cmd, {}), e => e.message.includes(WEB_UNSUPPORTED_CODE), cmd)
  for (const action of ['group_create', 'group_invite_create', 'group_leave', 'group_ai_add', 'group_rename']) {
    await assert.rejects(host.invoke('relay_group', { action, body: {} }), e => e.message.includes(WEB_UNSUPPORTED_CODE), action)
  }
  assert.equal(backend.seen.length, 0)
  assert.deepEqual([...LIFF_GROUP_ACTIONS], ['group_invite_preview', 'group_invite_accept', 'group_card_submit'])
})

test('#4409 LIFF 主機：會員動作照網頁的指令表打到同一個後台動作', async () => {
  const backend = fakeBackend([{ rooms: [] }, { messages: [] }, { ok: true }, { kind: 'room' }])
  const host = createLiffHost({ backend, login: fakeLogin([]) })
  assert.deepEqual(await host.invoke('relay_rooms'), { rooms: [] })
  await host.invoke('relay_room_read', { room: 'r1', since: 0 })
  await host.invoke('relay_room_post', { body: { room: 'r1', body: '你好' } })
  await host.invoke('relay_group', { action: 'group_invite_preview', body: { code: 'ABCDEFGH' } })
  assert.deepEqual(backend.seen.map(s => s.action), ['room_list', 'room_read', 'room_post', 'group_invite_preview'])
  assert.deepEqual(backend.seen[1].options.query.room, 'r1')
  const { client_id, ...post } = backend.seen[2].options.body
  assert.deepEqual(post, { room: 'r1', body: '你好' })
  assert.match(client_id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(backend.seen[3].options.body, { code: 'ABCDEFGH' })
  for (const cmd of LIFF_BACKEND_COMMANDS) assert.deepEqual(Object.keys(WEB_BACKEND_COMMANDS[cmd]).filter(k => !['action', 'query', 'body'].includes(k)), [], `${cmd} 在網頁版多了回應改寫或錯誤對照，LINE 這邊也要接上`)
})

test('#4409 LIFF 主機：憑證過期先重新換證再試一次；換不到才宣告無法使用，不無限重試', async () => {
  const renewed = fakeLogin([{ ok: true }])
  const okBackend = fakeBackend([signedOutError(), { rooms: [1] }])
  const host = createLiffHost({ backend: okBackend, login: renewed })
  assert.deepEqual(await host.invoke('relay_rooms'), { rooms: [1] })
  assert.equal(renewed.calls, 1)
  assert.equal(okBackend.seen.length, 2)

  const dead = fakeLogin([{ ok: false, reason: 'unusable' }])
  const events = []
  const host2 = createLiffHost({ backend: fakeBackend([signedOutError()]), login: dead })
  await host2.listen(LIFF_UNUSABLE_EVENT, p => events.push(p))
  await assert.rejects(host2.invoke('relay_rooms'), e => e.code === 'liff:unusable' && e.message === LIFF_TEXT.unusable)
  assert.deepEqual(events, [{ reason: 'unusable' }])

  const twice = fakeLogin([{ ok: true }])
  const host3 = createLiffHost({ backend: fakeBackend([signedOutError(), signedOutError()]), login: twice })
  const ev3 = []
  await host3.listen(LIFF_UNUSABLE_EVENT, p => ev3.push(p))
  await assert.rejects(host3.invoke('relay_rooms'), e => e.code === 'liff:unusable')
  assert.equal(twice.calls, 1)
  assert.deepEqual(ev3, [{ reason: 'unusable' }])

  const away = fakeLogin([{ ok: false, reason: 'redirecting' }])
  const host4 = createLiffHost({ backend: fakeBackend([signedOutError()]), login: away })
  const ev4 = []
  await host4.listen(LIFF_UNUSABLE_EVENT, p => ev4.push(p))
  await assert.rejects(host4.invoke('relay_rooms'), e => e.code === 'liff:redirecting')
  assert.deepEqual(ev4, [], '轉去 LINE 重新登入時不顯示無法使用')
})

test('#4409 LIFF 主機：後台其他錯誤照原樣丟，不重新換證', async () => {
  const login = fakeLogin([])
  const boom = Object.assign(new Error('room_read HTTP 404 not_found'), { status: 404 })
  const host = createLiffHost({ backend: fakeBackend([boom]), login })
  await assert.rejects(host.invoke('relay_room_read', { room: 'r1' }), e => e === boom)
  assert.equal(login.calls, 0)
})
