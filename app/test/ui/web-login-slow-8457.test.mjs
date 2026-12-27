import test from 'node:test'
import assert from 'node:assert/strict'
import { LOCK_WAIT_MS, LOGIN_FAILED_TEXT, RENEW_TIMEOUT_MS, createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { CREDENTIAL_KEY, createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'
import { BROWSER_LOGIN_STASH } from '../../ui/lib/account/browser-login.mjs'

const HOUR = 3_600_000
const NOW = 1e12
const box = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const tokens = (access = 'AT2') => json({ access_token: access, refresh_token: 'RT2', expires_in: 3600 })
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const stuck = (_u, init) => new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason)))

function browser({ now = () => NOW } = {}) {
  const b = { local: box(), sess: box(), url: '', reloads: 0, went: '', sent: [], waits: [], auth: async () => tokens(), relay: async () => json({ ok: true }) }
  b.open = () => {
    const session = createWebSession({ storage: b.local }), store = createCredentialStore({ storage: b.local, now })
    let login = null
    const backend = createBackend({ base: 'https://relay.test', session, log: () => {}, fetchFn: (u, init) => { b.sent.push({ action: new URL(u).searchParams.get('action'), init }); return b.relay(u, init) }, prepare: a => login.prepare(a), onSignedOut: c => login.expireFromBackend(c) })
    const page = { session: b.sess, search: () => b.url, clean: () => { b.url = '' }, reload: () => { b.reloads++ }, cover: () => {}, assign: u => { b.went = u }, origin: () => 'https://web.test', pathname: () => '/' }
    const timers = { setTimeout: (fn, ms) => b.waits.push({ fn, ms }), clearTimeout: () => {} }
    login = createWebLogin({ session, store, base: 'https://auth.test', anon: 'k', fetchFn: (u, init) => b.auth(u, init), page, backend, locks: null, now, timers, log: () => {} })
    return { login, session, store }
  }
  b.waitOver = async () => { for (const w of b.waits.splice(0)) if (w.ms === LOCK_WAIT_MS) w.fn(); await settle() }
  b.keep = expiresAt => createCredentialStore({ storage: b.local, now }).save({ access: 'AT', refresh: 'RT', expiresAt })
  return b
}
const doneAfterWait = async (b, work) => {
  let done = false
  const all = work.then(() => { done = true })
  await settle()
  assert.equal(done, false)
  await b.waitOver()
  assert.equal(done, true, `最多等 ${LOCK_WAIT_MS} 毫秒`)
  await all
}

test('#8457 網路卡住時按登出：最多等兩秒就回登入畫面，這個瀏覽器的登入清掉；通知後台的那次關掉分頁也送得出去', async () => {
  const b = browser(); b.keep(NOW + HOUR); b.relay = stuck
  const a = b.open(); await a.login.boot()
  assert.equal(a.session.signedIn(), true)
  await doneAfterWait(b, a.login.logout())
  assert.deepEqual([a.session.signedIn(), b.local.getItem(CREDENTIAL_KEY)], [false, null])
  assert.deepEqual(b.sent.map(s => [s.action, s.init.keepalive, s.init.headers['x-asn-user']]), [['web_logout', true, 'Bearer AT']])
})

test('#8457 登入快到期、還沒過期時按登出：不先續期，馬上通知後台', async () => {
  let t = NOW
  const b = browser({ now: () => t }); b.keep(NOW + HOUR)
  const a = b.open(); await a.login.boot()
  b.auth = stuck; t += HOUR - 5000
  await a.login.logout()
  assert.deepEqual(b.sent.map(s => s.action), ['web_logout'])
})

test('#8457 登入過期、續期卡住時按登出：一樣最多兩秒；續期後來才成功，不會把登入寫回來', async () => {
  let t = NOW
  const b = browser({ now: () => t }); b.keep(NOW + HOUR)
  const a = b.open(); await a.login.boot()
  let answer = null
  b.auth = () => new Promise(r => { answer = r }); t += 2 * HOUR
  await doneAfterWait(b, a.login.logout())
  answer(tokens()); await settle()
  assert.deepEqual([a.session.signedIn(), b.local.getItem(CREDENTIAL_KEY)], [false, null])
})

test('#8457 續期等回應的時候這個瀏覽器換了別人登入：慢回來的結果不蓋掉、也不清掉新的登入', async () => {
  for (const late of [() => tokens(), () => json({ error: 'invalid_grant' }, 400)]) {
    let t = NOW
    const b = browser({ now: () => t }); b.keep(NOW + HOUR)
    const a = b.open(); await a.login.boot()
    let answer = null
    b.auth = () => new Promise(r => { answer = r }); t += 2 * HOUR
    const out = a.login.logout(); await settle(); await b.waitOver(); await out
    createCredentialStore({ storage: b.local, now: () => t }).save({ access: 'NEW', refresh: 'NEWR', expiresAt: t + HOUR })
    answer(late()); await settle()
    assert.equal(JSON.parse(b.local.getItem(CREDENTIAL_KEY)).access, 'NEW')
  }
})

test('#8457 停在 PIN 那一頁，網路卡住時按登出或忘記 PIN：最多等兩秒，登入清掉、回登入畫面', async () => {
  for (const press of ['logout', 'forgotPin']) {
    const b = browser(); b.keep(NOW + HOUR)
    const a = b.open()
    b.relay = async () => json({ ok: true, pin: 'enter' })
    b.url = '?state=s&code=c'
    b.sess.setItem(BROWSER_LOGIN_STASH, JSON.stringify({ v: 'v', s: 's' }))
    await a.login.boot()
    assert.equal(a.login.status().pin.kind, 'enter')
    b.waits.length = 0; b.sent.length = 0; b.relay = stuck
    await doneAfterWait(b, a.login[press]())
    assert.deepEqual([b.local.getItem(CREDENTIAL_KEY), b.reloads], [null, 1], press)
    assert.deepEqual(b.sent.map(s => [s.action, s.init.keepalive]), [['web_logout', true]], press)
  }
})

const comeBack = async b => {
  await b.open().login.login('google')
  b.url = `?${new URL(new URL(b.went).searchParams.get('redirect_to')).searchParams}&code=abc`
}

test('#8457 從 Google 回來，換登入憑證等太久：說連不上；重新整理、網路好了就接著登入完', async t => {
  const b = browser(); await comeBack(b)
  const asked = []
  t.mock.method(AbortSignal, 'timeout', ms => { asked.push(ms); return AbortSignal.abort(new DOMException('timeout', 'TimeoutError')) })
  b.auth = (_u, init) => (init.signal.aborted ? Promise.reject(init.signal.reason) : new Promise(() => {}))
  const first = b.open(); await first.login.boot()
  assert.deepEqual(asked, [RENEW_TIMEOUT_MS])
  assert.deepEqual([first.session.signedIn(), first.login.status().failure], [false, LOGIN_FAILED_TEXT.network])
  t.mock.restoreAll()
  const bodies = []
  b.auth = async (_u, init) => { bodies.push(JSON.parse(init.body)); return tokens('AT') }
  const second = b.open(); await second.login.boot()
  assert.deepEqual([second.session.signedIn(), second.login.status().failure, b.url, b.sess.getItem(BROWSER_LOGIN_STASH)], [true, '', '', null])
  assert.deepEqual([bodies.length, bodies[0].auth_code], [1, 'abc'])
})

test('#8457 還在等的時候就按重新整理，也接得回來', async () => {
  const b = browser(); await comeBack(b)
  b.auth = stuck
  void b.open().login.boot(); await settle()
  b.auth = async () => tokens('AT')
  const again = b.open(); await again.login.boot()
  assert.equal(again.session.signedIn(), true)
})

test('#8457 後台回過了就不留：成功、被拒、回覆讀不懂，同一個網址再開一次都不會再拿去換', async () => {
  for (const reply of [() => tokens('AT'), () => json({ error: 'bad' }, 400), () => new Response('<html>', { status: 502 })]) {
    const b = browser(); await comeBack(b)
    const url = b.url
    let calls = 0
    b.auth = async () => { calls++; return reply() }
    await b.open().login.boot()
    assert.deepEqual([b.url, b.sess.getItem(BROWSER_LOGIN_STASH)], ['', null])
    b.url = url
    const replay = b.open(); await replay.login.boot()
    assert.equal(calls, 1)
    assert.equal(replay.login.status().failure, LOGIN_FAILED_TEXT.state)
  }
})

test('#8457 驗證對不上照舊擋：不送出、暫存馬上刪、網址清掉', async () => {
  const b = browser(); await comeBack(b)
  b.url = b.url.replace(/state=[^&]+/, 'state=other')
  let calls = 0
  b.auth = async () => { calls++; return tokens() }
  const a = b.open(); await a.login.boot()
  assert.deepEqual([calls, a.login.status().failure, b.url, b.sess.getItem(BROWSER_LOGIN_STASH)], [0, LOGIN_FAILED_TEXT.state, '', null])
})

test('#8457 連不上之後改按登入重來，或別的分頁先登入好了：網址上那次的不再用', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch') }
  const b = browser(); await comeBack(b); b.auth = offline
  const a = b.open(); await a.login.boot()
  assert.match(b.url, /code=abc/)
  await a.login.login('github')
  assert.equal(b.url, '')
  const c = browser(); await comeBack(c); c.auth = offline
  const d = c.open(); await d.login.boot(); c.keep(NOW + HOUR)
  d.login.storageChanged({ key: CREDENTIAL_KEY, newValue: c.local.getItem(CREDENTIAL_KEY) })
  assert.deepEqual([c.url, c.reloads], ['', 1])
})
