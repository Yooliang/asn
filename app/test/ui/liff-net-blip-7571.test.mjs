import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffLogin, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createLiffHost, LIFF_UNUSABLE_CODE, LIFF_UNUSABLE_EVENT } from '../../ui/lib/liff/liff-host.mjs'
import { createLiffApp, LiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { CONNECT_FAILED } from '../../ui/lib/notice/plain-errors.mjs'
import { signedOutError } from '../../ui/lib/web/web-backend.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const quiet = () => {}
const session = () => {
  let token = ''
  return { deviceId: () => 'D'.repeat(32), token: () => token, signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } }
}
const sdk = (init = async () => {}) => ({ init, isLoggedIn: () => true, isInClient: () => true, login() {}, getIDToken: () => 'a.b.c', getDecodedIDToken: () => ({ exp: Infinity }) })
const reply = (status, body = {}) => ({ ok: status < 300, status, json: async () => body })
const netDown = () => { throw Object.assign(new Error('Load failed'), { name: 'TypeError' }) }
const login = ({ init, fetchFn = async () => reply(200, { access_token: 'tok' }), s = session() } = {}) => createLiffLogin({ sdk: sdk(init), liffId: 'x', base: BASE, session: s, fetchFn, log: quiet })

test('#7571 打開時 LINE 那邊連不上：說檢查網路，不叫人去聯絡邀請的人；LINE 太忙說稍後再試；設定錯才是無法使用', async () => {
  const cases = [
    [Object.assign(new Error('Load failed'), { name: 'TypeError' }), 'offline'],
    [Object.assign(new Error('x'), { code: '0' }), 'offline'],
    [Object.assign(new Error('x'), { code: '500' }), 'busy'],
    [Object.assign(new Error('x'), { code: '429' }), 'busy'],
    [Object.assign(new Error('x'), { code: 'UNKNOWN' }), 'busy'],
    [Object.assign(new Error('x'), { code: 'INVALID_CONFIG' }), 'unusable'],
    [new Error('boom'), 'unusable'],
  ]
  for (const [err, reason] of cases) assert.deepEqual(await login({ init: async () => { throw err } }).boot(), { ok: false, reason }, `${err.name} ${err.code ?? ''}`)
})

test('#7571 後台一時出錯（408、500、502、504）算太忙，不說無法使用', async () => {
  for (const status of [408, 500, 502, 504]) assert.deepEqual(await login({ fetchFn: async () => reply(status) }).boot(), { ok: false, reason: 'busy' }, String(status))
  assert.deepEqual(await login({ fetchFn: async () => reply(503, { valid: true }) }).invitePreview('code'), { ok: false, reason: 'busy' }, '看邀請')
})

test('#7571 內容讀到一半斷線、或回來的是 Wi-Fi 登入頁：算連不上；真的回了沒有憑證的內容才是無法使用', async () => {
  const cut = { ok: true, status: 200, json: async () => { throw new TypeError('Load failed') } }
  const page = { ok: true, status: 200, json: async () => JSON.parse('<html>') }
  for (const [res, reason] of [[cut, 'offline'], [page, 'offline'], [reply(200, {}), 'unusable']]) {
    const l = login({ fetchFn: async () => res })
    assert.deepEqual(await l.boot(), { ok: false, reason })
    assert.deepEqual(await l.invitePreview('code'), { ok: false, reason }, '看邀請')
  }
})

const openPage = async reason => {
  let made = null
  const where = { pathname: '/', reloads: 0, reload: () => { where.reloads++ } }
  const Vue = { reactive: x => globalThis.Vue?.reactive?.(x) ?? x, createApp: (_c, props) => { made = props; return { component() {}, mount() {} } } }
  const page = { location: where, history: { state: null, pushState() {}, replaceState() {} }, addEventListener() {} }
  await mountLiff({ Vue, login: { boot: async () => ({ ok: false, reason }) }, hostCall: async () => ({}), page, log: quiet }).done
  return { ...made, where }
}

test('#7571 連不上或太忙的畫面有「重試」，按了重新載入；無法使用的沒有', async () => {
  for (const [reason, retry] of [['offline', true], ['busy', true], ['unusable', false], ['noToken', false]]) {
    const { app, where, ...rest } = await openPage(reason)
    const m = mountComponent(LiffApp, { app, ...rest })
    try {
      assert.ok(m.container.textContent.includes(LIFF_TEXT[reason]), reason)
      if (retry) {
        m.find('.asn-status button').click()
        assert.equal(where.reloads, 1, reason)
      } else assertNoEl(m, '.asn-status button')
    } finally { m.unmount() }
  }
})

test('#7802 開得太頻繁：畫面說五分鐘後再來、有「重試」，不說太忙；其他的 429 還是太忙', async () => {
  const often = reply(429, { error: 'line_too_often' })
  assert.deepEqual(await login({ fetchFn: async () => often }).boot(), { ok: false, reason: 'often' })
  assert.deepEqual(await login({ fetchFn: async () => often }).signup(), { ok: false, reason: 'often' }, '建立帳號')
  assert.deepEqual(await login({ fetchFn: async () => reply(429, { error: 'rate_limited' }) }).boot(), { ok: false, reason: 'busy' })
  const { app, where, ...rest } = await openPage('often')
  const m = mountComponent(LiffApp, { app, ...rest })
  try {
    assert.ok(m.container.textContent.includes('開得太頻繁了，請五分鐘後再來'))
    assert.ok(!m.container.textContent.includes('太忙'))
    m.find('.asn-status button').click()
    assert.equal(where.reloads, 1)
  } finally { m.unmount() }
})

test('#7571 用到一半才連不上（建立帳號、看邀請）也有「重試」', async () => {
  const login = { signup: async () => ({ ok: false, reason: 'offline' }), invitePreview: async () => ({ ok: false, reason: 'busy' }) }
  const app = () => createLiffApp({ hostCall: async () => ({}), login, nav: quiet, log: quiet, every: quiet })
  const invite = app()
  await invite.openConsent({ kind: 'invite', id: 'code' })
  assert.deepEqual([invite.state.page, invite.state.text, invite.state.retry], ['unusable', LIFF_TEXT.busy, true])
  const signup = app()
  await signup.openConsent({ kind: 'list' })
  signup.state.consent.agree = true
  await signup.signup()
  assert.deepEqual([signup.state.page, signup.state.text, signup.state.retry], ['unusable', LIFF_TEXT.offline, true])
})

const roomRow = { id: 'r1', name: '專案群', members: [] }
const signedInHost = async down => {
  const s = session()
  let expired = false
  const l = login({ s, fetchFn: async () => (down.on ? down.how() : reply(200, { access_token: `tok-${Math.random()}` })) })
  await l.boot()
  const backend = { call: async () => { if (expired && s.token() === down.old) throw signedOutError(); if (!s.signedIn()) throw signedOutError(); return { rooms: [roomRow] } } }
  down.old = s.token()
  const host = createLiffHost({ backend, login: l })
  const events = []
  host.listen(LIFF_UNUSABLE_EVENT, e => events.push(e))
  return { host, events, expire: () => { expired = true } }
}

for (const [name, how, text] of [['斷線', netDown, `${CONNECT_FAILED}：${LIFF_TEXT.offline}`], ['太忙', () => reply(503), LIFF_TEXT.busy], ['開得太頻繁', () => reply(429, { error: 'line_too_often' }), LIFF_TEXT.often]]) {
  test(`#7571 用到一半登入到期、換新的時候剛好${name}：只有這一次失敗，畫面不收掉，下一次自己接回來`, async () => {
    const down = { on: false, how }
    const { host, events, expire } = await signedInHost(down)
    const app = createLiffApp({ hostCall: host.invoke, nav: quiet, log: quiet, every: quiet })
    await app.open({ kind: 'list' })
    assert.equal(app.state.list, 'ready')
    expire()
    down.on = true
    await assert.rejects(host.invoke('relay_rooms'), e => e.message === text && e.code !== LIFF_UNUSABLE_CODE)
    await app.loadRooms()
    assert.equal(app.state.page, 'list', '不換成打不開的畫面')
    assert.deepEqual(events, [])
    down.on = false
    await app.loadRooms()
    assert.deepEqual([app.state.page, app.state.list, app.state.rooms.length], ['list', 'ready', 1])
  })
}
