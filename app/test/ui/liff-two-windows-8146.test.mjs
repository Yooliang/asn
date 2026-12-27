import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { browserLocks } from '../helpers/browser-locks.mjs'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { createLiffLogin, LIFF_CONSENT_REASON, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { createLiffShare, LIFF_ASK_MS, LIFF_OPEN_LOCK, shareChannel } from '../../ui/lib/liff/liff-share.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession, WEB_DEVICE_KEY } from '../../ui/lib/web/web-session.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const HOUR_MAX = 10
const ASK_TURNS = 300
const ROOM = { id: 'r1', name: '案子', members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 1 }
const PHOTO = { kind: 'image', name: '照片.webp', data: Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(40, 1)]).toString('base64'), width: 10, height: 10 }
const LINE_A = 'U' + 'a'.repeat(32)
const LINE_B = 'U' + 'b'.repeat(32)
const part = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const idTokenOf = sub => `${part({ alg: 'HS256' })}.${part({ sub })}.sig`
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)) }

function relay({ accounts = [LINE_A, LINE_B] } = {}) {
  const known = new Set(accounts)
  const live = new Map()
  const logins = []
  const files = new Map()
  const hooks = {}
  const reply = (status, body) => new Response(JSON.stringify(body), { status })
  const userOf = token => [...live].find(([, t]) => t === token)?.[0]
  return {
    logins, known, live, hooks,
    end: () => live.clear(),
    fetchFn: async (url, init) => {
      const action = new URL(url).searchParams.get('action') ?? 'upload'
      const hook = hooks[action]
      delete hooks[action]
      await hook?.()
      if (action === 'upload') return reply(200, {})
      const device = init.headers['x-asn-web']
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : {}
      if (action === 'liff_login') {
        const { sub } = JSON.parse(Buffer.from(body.id_token.split('.')[1], 'base64url'))
        logins.push(sub)
        if (logins.length > HOUR_MAX) return reply(429, { error: 'rate_limited' })
        if (!known.has(sub) && !body.consent) return reply(409, { error: 'signup_consent_required' })
        known.add(sub)
        const token = `asn.${sub.slice(0, 2)}.${logins.length}`
        live.set(`${device}/${sub}`, token)
        return reply(200, { access_token: token })
      }
      const token = init.headers['x-asn-user'].replace('Bearer ', '')
      const user = userOf(token)
      if (!user || !user.startsWith(`${device}/`)) return reply(401, { error: 'unauthorized' })
      if (action === 'room_list') return reply(200, { rooms: [ROOM] })
      if (action === 'room_read') return reply(200, { messages: [{ seq: 1, from: '~u:b', from_name: '阿明', from_kind: 'human', body: '早', at: '2026-12-24T00:00:00Z' }] })
      if (action === 'attach_init') {
        const id = randomUUID()
        files.set(id, token)
        return reply(200, { id, upload_url: 'https://relay.example/storage/up' })
      }
      if (action === 'attach_commit') return files.get(body.id) === token ? reply(200, { ok: true }) : reply(404, { error: 'not_found' })
      if (action === 'room_post') return body.attachment_ids.every(id => files.get(id) === token) ? reply(200, { seq: 2 }) : reply(404, { error: 'not_found' })
      throw new Error(`沒有準備 ${action}`)
    },
  }
}

function browser(srv, { line = LINE_A, locks = browserLocks(), channels = true } = {}) {
  const name = randomUUID()
  const saved = new Map([[WEB_DEVICE_KEY, 'D'.repeat(32)]])
  const storage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v), removeItem: k => void saved.delete(k) }
  const wires = []
  const logs = []
  const b = { name, line, saved, logs, wires, locks, clock: 1_000, waits: 0, fresh: true }
  const makeChannel = channel => {
    const c = new BroadcastChannel(`${name}/${channel}`)
    c.unref()
    const send = c.postMessage.bind(c)
    c.postMessage = data => { wires.push({ channel, data }); b.sent?.(data, channel); send(data) }
    return c
  }
  b.open = ({ turnMs } = {}) => {
    const log = (...a) => logs.push(a.join(' '))
    const session = createWebSession({ storage })
    const w = { session, reloads: 0, redirects: 0 }
    const sdk = { init: async () => {}, isLoggedIn: () => true, isInClient: () => false, login: () => { w.redirects++ }, logout() {}, getIDToken: () => idTokenOf(b.line), getDecodedIDToken: () => ({ sub: b.line, exp: b.fresh ? Infinity : 0 }) }
    const setTimer = (fn, ms) => {
      if (ms === LIFF_ASK_MS) b.waits++
      const t = { live: true }
      let n = 0
      const step = () => { if (!t.live) return; if (++n >= ASK_TURNS) fn(); else setImmediate(step) }
      step()
      return t
    }
    const clearTimer = t => { t.live = false }
    const share = createLiffShare({ locks, makeChannel: channels ? makeChannel : null, setTimer, clearTimer, log, ...(turnMs ? { turnMs } : {}) })
    const now = () => (b.clock += 1)
    w.login = createLiffLogin({ sdk, liffId: 'x', base: BASE, session, fetchFn: srv.fetchFn, now, reload: () => { w.reloads++ }, here: () => '', log, share })
    const host = createLiffHost({ backend: createBackend({ base: BASE, session, fetchFn: srv.fetchFn, log }), login: w.login, base: BASE, fetchFn: srv.fetchFn })
    w.call = host.invoke
    w.app = createLiffApp({ hostCall: host.invoke, nav: () => {}, login: w.login, log, now, every: () => 1 })
    w.enter = async () => {
      const out = await w.login.boot()
      if (out.ok) await w.app.open(liffRoute('/c/r1'))
      return out
    }
    w.round = async () => { b.clock += 60_000; await w.app.poll.tick(); await settle() }
    return w
  }
  return b
}

test('#8146 兩個視窗同時開著十輪：只登入一次，都停在群組，不會變太忙', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  assert.deepEqual(await y.enter(), { ok: true, shared: true })
  for (let i = 0; i < 10; i++) { await x.round(); await y.round() }
  assert.equal(srv.logins.length, 1)
  assert.deepEqual([x.app.state.page, y.app.state.page, x.app.state.bar, y.app.state.bar], ['room', 'room', null, null])
})

test('#8146 機器忙到回答比等待時間還慢才到：照樣拿來用，不重登', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  b.sent = data => { if (data.ask === true) for (const end = Date.now() + 150; Date.now() < end;); }
  assert.deepEqual(await y.enter(), { ok: true, shared: true })
  assert.equal(srv.logins.length, 1)
})

test('#8146 兩個視窗同一刻打開：只有一個去登入，另一個等它登入好拿來用', async () => {
  const srv = relay()
  const b = browser(srv)
  const windows = [b.open(), b.open(), b.open()]
  await Promise.all(windows.map(w => w.enter()))
  assert.equal(srv.logins.length, 1)
  assert.deepEqual(windows.map(w => w.app.state.page), ['room', 'room', 'room'])
})

for (const at of ['attach_init', 'upload', 'attach_commit', 'room_post']) {
  test(`#8146 傳照片到 ${at} 時另一個視窗打開群組：照片照樣傳得完`, async () => {
    const srv = relay()
    const b = browser(srv)
    const [x, y] = [b.open(), b.open()]
    await x.enter()
    srv.hooks[at] = () => y.enter()
    assert.equal(await x.app.attach(PHOTO, '', () => {}), true, x.app.state.bar?.text)
    assert.equal(y.app.state.page, 'room')
    assert.equal(srv.logins.length, 1)
  })
}

test('#8146 另一個 LINE 帳號的視窗各自登入，憑證不會送到它聽的地方', async () => {
  const srv = relay()
  const b = browser(srv)
  const x = b.open()
  await x.enter()
  b.line = LINE_B
  const y = b.open()
  assert.deepEqual(await y.enter(), { ok: true })
  assert.deepEqual(srv.logins, [LINE_A, LINE_B])
  assert.notEqual(x.session.token(), y.session.token())
  assert.deepEqual(b.wires.filter(m => m.data.token), [])
  const z = b.open()
  await z.enter()
  assert.equal(z.session.token(), y.session.token())
  assert.deepEqual(b.wires.filter(m => m.data.token).map(m => m.channel), [shareChannel(`${'D'.repeat(32)}/${LINE_B}`)])
})

test('#8146 開著的時候別的視窗換了 LINE 帳號：登入失效後整頁重開，不拿新帳號的登入接著用舊帳號的畫面', async () => {
  const srv = relay()
  const b = browser(srv)
  const x = b.open()
  await x.enter()
  b.line = LINE_B
  const y = b.open()
  await y.enter()
  srv.live.delete(`${'D'.repeat(32)}/${LINE_A}`)
  await assert.rejects(x.call('relay_rooms', {}), e => e.message === LIFF_TEXT.redirecting)
  assert.deepEqual([x.reloads, x.session.signedIn(), srv.logins.length], [1, false, 2])
})

test('#8146 問的時候換了 LINE 帳號：問到的那份不用，照新帳號登入', async () => {
  const srv = relay()
  const b = browser(srv)
  const x = b.open()
  await x.enter()
  const y = b.open()
  b.sent = data => { if (data.ask) b.line = LINE_B }
  assert.deepEqual(await y.login.boot(), { ok: true })
  assert.deepEqual(srv.logins, [LINE_A, LINE_B])
  assert.notEqual(y.session.token(), x.session.token())
})

test('#8146 登入失效時先看別的視窗：第一個重新登入，其他的拿它的，不再互相踢', async () => {
  const srv = relay()
  const b = browser(srv)
  const windows = [b.open(), b.open(), b.open()]
  for (const w of windows) await w.enter()
  srv.end()
  for (let i = 0; i < 3; i++) for (const w of windows) await w.round()
  assert.equal(srv.logins.length, 2)
  assert.deepEqual(windows.map(w => w.app.state.page), ['room', 'room', 'room'])
  srv.end()
  await Promise.all(windows.map(w => w.round()))
  assert.equal(srv.logins.length, 3)
})

test('#8146 新開的視窗拿到別的視窗還不知道已失效的登入：自己重新登入，不會寫無法使用', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  srv.end()
  assert.deepEqual(await y.enter(), { ok: true, shared: true })
  assert.deepEqual([y.app.state.page, srv.logins.length], ['room', 2])
  await x.round()
  assert.deepEqual([x.app.state.page, srv.logins.length, x.session.token() === y.session.token()], ['room', 2, true])
})

test('#8146 登入失效後拿到別的視窗的登入，那份也早就失效：再登入一次就好，不會寫無法使用', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  srv.end()
  await y.enter()
  srv.end()
  await x.round()
  assert.deepEqual([x.app.state.page, x.app.state.bar, srv.logins.length], ['room', null, 3])
})

test('#8146 收到比手上更舊的登入不拿來用', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  await y.enter()
  y.session.clearToken()
  srv.end()
  b.sent = (data, channel) => {
    if (!data.ask) return
    const stray = new BroadcastChannel(`${b.name}/${channel}`)
    stray.postMessage({ token: 'asn.old.0', at: data.after })
    stray.close()
  }
  const got = []
  x.session.onChange(on => { if (on) got.push(x.session.token()) })
  await x.round()
  assert.deepEqual(got, ['asn.Ua.2'])
})

test('#8146 帳號沒了：別的視窗知道手上那份已失效就不再給，重開的視窗看到同意頁', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  await y.enter()
  srv.end()
  srv.known.clear()
  await assert.rejects(y.call('relay_rooms', {}), e => e.message === LIFF_TEXT.consent)
  assert.equal(x.session.signedIn(), true)
  assert.deepEqual(await b.open().enter(), { ok: false, reason: LIFF_CONSENT_REASON })
})

test('#8146 兩個視窗都停在同意頁：第一個建好帳號，第二個按同意時用同一次登入', async () => {
  const srv = relay({ accounts: [] })
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  assert.equal((await x.login.boot()).reason, LIFF_CONSENT_REASON)
  assert.equal((await y.login.boot()).reason, LIFF_CONSENT_REASON)
  assert.deepEqual(await x.login.signup(), { ok: true })
  assert.deepEqual(await y.login.signup(), { ok: true, shared: true })
  assert.equal(x.session.token(), y.session.token())
})

test('#8146 LINE 給的登入資料過期了，但別的視窗已有新的登入：直接用，不跳去 LINE 重新登入', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  await y.enter()
  srv.end()
  await x.round()
  b.fresh = false
  await y.round()
  assert.deepEqual([y.redirects, y.app.state.page, srv.logins.length], [0, 'room', 2])
  srv.end()
  await y.call('relay_rooms', {}).catch(() => {})
  assert.equal(y.redirects, 1)
})

test('#8146 換好登入之後才回來的舊請求，拿現在這份再送，不再登入一次', async () => {
  const srv = relay()
  const b = browser(srv)
  const x = b.open()
  await x.enter()
  let late
  srv.hooks.room_list = () => new Promise(r => { late = r })
  const old = x.call('relay_rooms', {})
  await settle()
  srv.end()
  await x.call('relay_room_read', { room: 'r1' })
  assert.equal(srv.logins.length, 2)
  late()
  assert.equal((await old).rooms.length, 1)
  assert.equal(srv.logins.length, 2)
  srv.hooks.room_list = () => new Promise(r => { late = r })
  const older = x.call('relay_rooms', {})
  await settle()
  srv.end()
  await x.call('relay_room_read', { room: 'r1' })
  srv.end()
  late()
  assert.equal((await older).rooms.length, 1, '現在這份也剛失效就再登入，不寫無法使用')
})

for (const [what, lack] of Object.entries({ '沒有 BroadcastChannel': { channels: false }, '沒有 navigator.locks': { locks: null } })) {
  test(`#8146 舊瀏覽器${what}：照舊各自登入，照樣進得去`, async () => {
    const srv = relay()
    const b = browser(srv, lack)
    const [x, y] = [b.open(), b.open()]
    await x.enter()
    assert.deepEqual(await y.enter(), { ok: true })
    assert.deepEqual([x.app.state.page, y.app.state.page, srv.logins.length], ['room', 'room', 2])
    assert.deepEqual([b.wires, b.logs], [[], []])
  })
}

test('#8146 只開一個視窗不多等；有別的視窗但不回答，等一下就自己登入', async () => {
  const srv = relay()
  const b = browser(srv)
  const x = b.open()
  await x.enter()
  assert.deepEqual([b.waits, srv.logins.length], [0, 1])
  x.session.clearToken()
  await b.open().enter()
  assert.deepEqual([b.waits, srv.logins.length], [1, 2])
})

test('#8146 別的視窗登入卡住：等不到就自己登入，不會一直停在啟動畫面', async () => {
  const srv = relay()
  const b = browser(srv)
  srv.hooks.liff_login = () => new Promise(() => {})
  void b.open().enter()
  await settle()
  const y = b.open({ turnMs: 30 })
  const alive = setTimeout(() => {}, 5_000)
  await y.enter()
  clearTimeout(alive)
  assert.equal(y.app.state.page, 'room')
})

test('#8146 登入憑證只在視窗的記憶體裡：瀏覽器存檔和記錄都沒有，也不送給沒在問的視窗', async () => {
  const srv = relay()
  const b = browser(srv)
  const [x, y] = [b.open(), b.open()]
  await x.enter()
  assert.deepEqual(b.wires, [], '沒人問就不送')
  await y.enter()
  srv.end()
  await x.round()
  await y.round()
  assert.ok(b.wires.some(m => m.data.token))
  assert.deepEqual([...b.saved.keys()], [WEB_DEVICE_KEY])
  assert.ok(b.logs.length > 0)
  for (const token of ['asn.', idTokenOf(LINE_A), LINE_A]) assert.ok(b.logs.every(l => !l.includes(token)), token)
  assert.equal(b.locks.held(LIFF_OPEN_LOCK), 2)
})
