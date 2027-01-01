import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createLiffApp, LiffApp, LIFF_CONSENT_TEXT, LIFF_JOINED_FAIL } from '../../ui/lib/liff/liff-app.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { createLiffLogin, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createBackend, REQUEST_TIMEOUT_MS } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { STATUS_TEXT } from '../../ui/lib/core/ui-kit.mjs'

const ORIGIN = 'https://line.example'
const BASE = 'https://relay.example/functions/v1/relay'
const CODE = 'Abcdefgh12345678_-xy'
const WAITING = '現在讀不到這個群組，讀到就會自動打開'
const TO_LIST = '回群組清單'
const SUSPENDED = '這個帳號目前停用中，請聯絡管理的人'
const FULL = '這個帳號登入的地方太多了，很久沒用的會自動登出，請晚一點再試一次'
const row = (id, name) => ({ id, name, members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 1 })
const quiet = () => {}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)) }
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: k => void m.delete(k) } }
const reply = (status, body) => new Response(JSON.stringify(body), { status })
const actionOf = url => new URL(url).searchParams.get('action')

const browser = start => {
  const entries = [{ path: start, state: null }]
  let at = 0
  let left = 0
  const listeners = {}
  const url = () => new URL(entries[at].path, ORIGIN)
  const history = {
    get state() { return entries[at].state },
    pushState: (state, _t, path) => { entries.splice(at + 1, Infinity, { path, state }); at += 1 },
    replaceState: (state, _t, path) => { entries[at] = { path, state } },
    back: () => { setImmediate(() => { if (at > 0) { at -= 1; listeners.popstate?.() } else left += 1 }) },
  }
  return { history, paths: () => entries.map(e => e.path), at: () => at, left: () => left, addEventListener: (k, fn) => { listeners[k] = fn }, location: { get pathname() { return url().pathname }, get search() { return url().search }, get hash() { return url().hash }, reload() {} } }
}

async function phone(start, { rooms = [row('r1', '案子'), row('r2', '另一案')], joined = false } = {}) {
  const w = { down: true, rooms, asked: 0, page: browser(start) }
  const hostCall = async (cmd, args) => {
    if (args?.action === 'group_invite_preview') return joined ? { joined: true, room_id: 'r1' } : { kind: 'room', room_name: '案子', inviter_name: '阿明' }
    if (cmd === 'relay_rooms') w.asked += 1
    if (w.down) throw new Error('Failed to fetch')
    return cmd === 'relay_rooms' ? { rooms: w.rooms } : { messages: [] }
  }
  let props
  const Vue = { reactive: x => globalThis.Vue.reactive(x), createApp: (_c, p) => { props = p; return { component() {}, mount() {} } } }
  const holder = mountComponent({ render: () => null })
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall, page: w.page, log: quiet })
  await m.done
  const screen = mountComponent(LiffApp, props)
  holder.unmount()
  return Object.assign(w, {
    app: m.app,
    text: () => screen.container.textContent.replace(/\s+/g, ' ').trim(),
    press: async label => { await screen.trigger(screen.findByText(label), 'click'); await settle() },
    back: async () => { w.page.history.back(); await settle() },
    again: async () => { await m.app.poll.wake(true); await settle() },
    end: () => screen.unmount(),
  })
}

test('#8458 點 LINE 通知進來剛好斷線：說讀到就會自動打開，網路好了自己打開那個群組，上一頁回到清單', async () => {
  const w = await phone('/c/r1?from=push')
  try {
    assert.equal(w.text(), `${WAITING}${STATUS_TEXT.retry}${TO_LIST}`)
    assert.deepEqual(w.page.paths(), ['/', '/c/r1?from=push'])
    await w.again()
    assert.ok(w.text().startsWith(WAITING), '還讀不到就繼續等')
    w.down = false
    await w.again()
    assert.deepEqual([w.app.state.page, w.app.state.room], ['room', 'r1'])
    await w.back()
    assert.deepEqual([w.page.location.pathname, w.app.state.page, w.app.state.list], ['/', 'list', 'ready'])
  } finally { w.end() }
})

test('#8458 等群組的時候按重試：讀到就打開那個群組，歷程還是清單在下面', async () => {
  const w = await phone('/c/r2')
  try {
    w.down = false
    await w.press(STATUS_TEXT.retry)
    assert.deepEqual([w.app.state.page, w.app.state.room], ['room', 'r2'])
    assert.deepEqual(w.page.paths(), ['/', '/c/r2'])
  } finally { w.end() }
})

test('#8458 等群組的時候按「回群組清單」：停在清單，網路好了也不會被帶進群組；清單再上一頁就離開', async () => {
  const w = await phone('/c/r1')
  try {
    void w.app.toList()
    await w.press(TO_LIST)
    assert.deepEqual([w.page.location.pathname, w.page.at(), w.page.left(), w.app.state.page], ['/', 0, 0, 'list'], '連按兩下也只退一步')
    w.down = false
    await w.again()
    assert.deepEqual([w.app.state.page, w.app.state.list], ['list', 'ready'])
    await w.back()
    assert.equal(w.page.left(), 1)
  } finally { w.end() }
})

test('#8458 從通知進來時斷線、其實已經被移出那個群組：讀到清單就說無法使用，不再一直讀', async () => {
  const w = await phone('/c/r1', { rooms: [row('r2', '另一案')] })
  try {
    w.down = false
    await w.again()
    assert.deepEqual([w.app.state.page, w.app.state.text], ['unusable', LIFF_TEXT.unusable])
    const before = w.asked
    await w.again()
    assert.equal(w.asked, before)
    await w.back()
    assert.equal(w.app.state.list, 'ready')
  } finally { w.end() }
})

test('#8458 早就加入的人再點一次邀請：上一頁也回得到清單', async () => {
  const w = await phone(`/i/${CODE}`, { joined: true })
  try {
    await settle()
    assert.ok(w.text().startsWith(LIFF_JOINED_FAIL))
    assert.deepEqual(w.page.paths(), ['/', '/c/r1'])
    w.down = false
    await w.press(TO_LIST)
    assert.deepEqual([w.app.state.page, w.app.state.list], ['list', 'ready'])
  } finally { w.end() }
})

const sdk = { init: async () => {}, isLoggedIn: () => true, isInClient: () => true, getIDToken: () => 'aaaaaaaa.bbbbbbbb.cccccccc', getDecodedIDToken: () => ({ exp: Infinity }) }
const loginWith = (fetchFn, session = createWebSession({ storage: memory() }), more = {}) => createLiffLogin({ sdk, liffId: 'x', base: BASE, session, fetchFn, log: quiet, ...more })

const guest = (login, session, fetchFn) => {
  const host = createLiffHost({ backend: createBackend({ base: BASE, session, fetchFn, log: quiet }), login })
  let app
  const m = mountComponent(LiffApp, V => ({ app: app = createLiffApp({ hostCall: host.invoke, nav: quiet, login, reactive: V.reactive, log: quiet, every: quiet }) }))
  return { app, host, text: () => m.container.textContent.replace(/\s+/g, ' ').trim(), press: async label => { await m.trigger(m.findByText(label), 'click'); await settle() }, end: () => m.unmount() }
}

const stuckUntilAborted = init => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)))

test('#8458 按同意並建立帳號時網路卡住：時間到說檢查網路、可以重試；後台其實建好了，重試接得上、進得了群組', async t => {
  const cuts = []
  t.mock.method(AbortSignal, 'timeout', () => {
    const c = new AbortController()
    cuts.push(() => c.abort(new DOMException('', 'TimeoutError')))
    return c.signal
  })
  let made = 0
  let hang = true
  const answers = {
    liff_login: (body, init) => {
      if (!made && !body.consent) return reply(409, { error: 'signup_consent_required' })
      if (body.consent) made += 1
      return hang ? stuckUntilAborted(init) : reply(200, { access_token: 'tok' })
    },
    liff_invite_preview: () => reply(200, { valid: true, inviter_name: '阿明', room_name: '案子' }),
    group_invite_preview: () => reply(200, { kind: 'room', room_name: '案子', inviter_name: '阿明' }),
    group_invite_accept: () => reply(200, { room_id: 'r1' }),
    room_list: () => reply(200, { rooms: [row('r1', '案子')] }),
    room_read: () => reply(200, { messages: [] }),
  }
  const fetchFn = async (url, init) => answers[actionOf(url)](init.body ? JSON.parse(init.body) : null, init)
  const open = async () => {
    const session = createWebSession({ storage: memory() })
    const login = loginWith(fetchFn, session)
    return { out: await login.boot(), g: guest(login, session, fetchFn) }
  }
  const first = await open()
  try {
    assert.equal(first.out.reason, 'consent')
    await first.g.app.openConsent({ kind: 'invite', id: CODE })
    first.g.app.state.consent.agree = true
    await settle()
    await first.g.press(LIFF_CONSENT_TEXT.join)
    assert.ok(first.g.text().includes(LIFF_CONSENT_TEXT.creating))
    for (const cut of cuts) cut()
    await settle()
    assert.equal(first.g.text(), `${LIFF_TEXT.offline}${STATUS_TEXT.retry}`)
  } finally { first.g.end() }
  hang = false
  const second = await open()
  try {
    assert.deepEqual(second.out, { ok: true }, '帳號已經在，不用再同意一次')
    await second.g.app.open({ kind: 'invite', id: CODE })
    await settle()
    await second.g.press('加入群組')
    assert.deepEqual([second.g.app.state.page, second.g.app.state.room, made], ['room', 'r1', 1])
  } finally { second.g.end() }
})

test('#8458 登入、建立帳號、看邀請都跟網頁版一樣等 30 秒；回應讀到一半卡住也算在裡面', async t => {
  const waits = []
  t.mock.method(AbortSignal, 'timeout', ms => {
    waits.push(ms)
    const c = new AbortController()
    setTimeout(() => c.abort(new DOMException('', 'TimeoutError')), 5)
    return c.signal
  })
  const slowBody = async (_url, init) => ({ ok: true, status: 200, json: () => stuckUntilAborted(init) })
  const login = loginWith(slowBody)
  assert.deepEqual(await login.boot(), { ok: false, reason: 'offline' })
  assert.deepEqual(await login.signup(), { ok: false, reason: 'offline' })
  assert.deepEqual(await login.invitePreview(CODE), { ok: false, reason: 'offline' })
  assert.deepEqual([REQUEST_TIMEOUT_MS, waits], [30_000, [30_000, 30_000, 30_000]])
})

const REFUSALS = [
  ['帳號停用中', 403, 'tenant_inactive', 'suspended', SUSPENDED, false],
  ['登入的地方太多', 429, 'web_full', 'full', FULL, true],
  ['後台真的出錯', 500, 'internal', 'busy', LIFF_TEXT.busy, true],
  ['沒見過的新代碼', 403, 'brand_new_code', 'unusable', LIFF_TEXT.unusable, false],
]

for (const [what, status, error, reason, said, retry] of REFUSALS) {
  test(`#8458 ${what}：打開時和建立帳號時都說自己的原因，${retry ? '有' : '沒有'}重試`, async () => {
    const refuse = async () => reply(status, { error })
    assert.deepEqual(await loginWith(refuse).boot(), { ok: false, reason })
    const session = createWebSession({ storage: memory() })
    const g = guest(loginWith(refuse, session), session, refuse)
    try {
      await g.app.openConsent({ kind: 'list' })
      g.app.state.consent.agree = true
      await settle()
      await g.press(LIFF_CONSENT_TEXT.create)
      assert.equal(g.text(), `${said}${retry ? STATUS_TEXT.retry : ''}`)
    } finally { g.end() }
  })

  test(`#8458 ${what}：LINE 入口打開就遇到，畫面說自己的原因`, async () => {
    const page = browser('/')
    let props
    const V = { reactive: x => x, createApp: (_c, p) => { props = p; return { component() {}, mount() {} } } }
    await mountLiff({ Vue: V, login: loginWith(async () => reply(status, { error })), hostCall: async () => ({}), page, log: quiet }).done
    assert.deepEqual([props.app.state.page, props.app.state.text, props.app.state.retry], ['unusable', said, retry])
  })
}

for (const [what, first, then, said, retry] of [
  ['這一次就回停用', [403, 'tenant_inactive'], null, SUSPENDED, false],
  ['登入到期、換新的時候才知道停用', [401, 'unauthorized'], [403, 'tenant_inactive'], SUSPENDED, false],
  ['登入到期、換新的時候登入的地方已經滿了', [401, 'unauthorized'], [429, 'web_full'], FULL, true],
]) {
  test(`#8458 用到一半，${what}：畫面換成原因，不停在讀不到`, async () => {
    let broken = false
    const session = createWebSession({ storage: memory() })
    const fetchFn = async url => {
      const login = actionOf(url) === 'liff_login'
      const no = broken ? (login ? then : first) : null
      if (no) return reply(no[0], { error: no[1] })
      return login ? reply(200, { access_token: 'tok' }) : reply(200, { rooms: [row('r1', '案子')] })
    }
    const login = loginWith(fetchFn, session)
    await login.boot()
    const g = guest(login, session, fetchFn)
    try {
      await g.app.open({ kind: 'list' })
      assert.equal(g.app.state.list, 'ready')
      broken = true
      await g.app.loadRooms({ quiet: true })
      await settle()
      assert.equal(g.text(), `${said}${retry ? STATUS_TEXT.retry : ''}`)
    } finally { g.end() }
  })
}
