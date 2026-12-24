import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffLogin, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createLiffHost, LIFF_UNUSABLE_CODE, LIFF_UNUSABLE_EVENT } from '../../ui/lib/liff/liff-host.mjs'
import { startLiff } from '../../ui/lib/liff/liff-entry.mjs'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { signedOutError } from '../../ui/lib/web/web-backend.mjs'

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
    [Object.assign(new Error('x'), { code: '500' }), 'busy'],
    [Object.assign(new Error('x'), { code: '429' }), 'busy'],
    [Object.assign(new Error('x'), { code: 'UNKNOWN' }), 'busy'],
    [Object.assign(new Error('x'), { code: 'INVALID_CONFIG' }), 'unusable'],
    [new Error('boom'), 'unusable'],
  ]
  for (const [err, reason] of cases) assert.deepEqual(await login({ init: async () => { throw err } }).boot(), { ok: false, reason }, `${err.name} ${err.code ?? ''}`)
})

test('#7571 後台一時出錯（500、502、504）算太忙，不說無法使用', async () => {
  for (const status of [500, 502, 504]) assert.deepEqual(await login({ fetchFn: async () => reply(status) }).boot(), { ok: false, reason: 'busy' }, String(status))
})

test('#7571 連不上或太忙的畫面有「重試」，按了重新載入；無法使用的沒有', async () => {
  for (const [reason, retry] of [['offline', true], ['busy', true], ['unusable', false], ['noToken', false]]) {
    let restarts = 0
    const app = createLiffApp({ hostCall: async () => ({}), nav: quiet, log: quiet, every: quiet, restart: () => { restarts++ } })
    const entry = startLiff({ log: quiet, login: { boot: async () => ({ ok: false, reason }) }, view: { show: ({ phase, text, retry: again }) => { if (phase === 'unusable') app.showUnusable(text, { retry: again }) } } })
    await entry.done
    assert.deepEqual([app.state.page, app.state.text, app.state.retry], ['unusable', LIFF_TEXT[reason], retry], reason)
    app.restart()
    assert.equal(restarts, 1)
  }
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

for (const [name, how, text] of [['斷線', netDown, LIFF_TEXT.offline], ['太忙', () => reply(503), LIFF_TEXT.busy]]) {
  test(`#7571 用到一半登入到期、換新的時候剛好${name}：只有這一次失敗，畫面不收掉，下一次自己接回來`, async () => {
    const down = { on: false, how }
    const { host, events, expire } = await signedInHost(down)
    const app = createLiffApp({ hostCall: host.invoke, nav: quiet, log: quiet, every: quiet })
    await app.open({ kind: 'list' })
    assert.equal(app.state.list, 'ready')
    expire()
    down.on = true
    await assert.rejects(host.invoke('relay_rooms'), e => e.message.endsWith(text) && e.code !== LIFF_UNUSABLE_CODE)
    await app.loadRooms()
    assert.equal(app.state.page, 'list', '不換成打不開的畫面')
    assert.deepEqual(events, [])
    down.on = false
    await app.loadRooms()
    assert.deepEqual([app.state.page, app.state.list, app.state.rooms.length], ['list', 'ready', 1])
  })
}
