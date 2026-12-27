import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { webcrypto } from 'node:crypto'
import { createWebLogin, SIGNED_OUT_NOTICE, LOGIN_FAILED_TEXT, WEB_FULL_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend, WEB_FULL_CODE } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createCredentialStore, IDLE_MAX_MS } from '../../ui/lib/account/browser-credential.mjs'
import { BROWSER_LOGIN_STASH, LOGIN_CANNOT_STORE } from '../../ui/lib/account/browser-login.mjs'
import { AsnWebLoginGate } from '../../ui/parts/web-login-gate.mjs'
import { mountComponent } from '../helpers/render.mjs'

globalThis.crypto ??= webcrypto

const BASE = 'https://relay.example.test'
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), has: k => m.has(k) } }
const clock = start => { let t = start; return { now: () => t, set: v => { t = v } } }
const mutex = () => { let tail = Promise.resolve(); return { request: (_n, fn) => { const r = tail.then(fn); tail = r.then(() => {}, () => {}); return r } } }
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} }

function rig({ search = '', fetchFn = async () => ({ status: 200, json: async () => ({}) }), now = 1000, backendFetch = null } = {}) {
  const local = memory(), sess = memory(), k = clock(now), calls = []
  const session = createWebSession({ storage: local })
  const store = createCredentialStore({ storage: local, now: k.now })
  const state = { search, assigned: [], cleaned: 0 }
  const page = { session: sess, search: () => state.search, origin: () => 'https://app.example.test', pathname: () => '/pages/list/list.html', assign: u => state.assigned.push(u), clean: () => { state.cleaned += 1; state.search = '' } }
  const hooks = {}
  const backend = createBackend({ base: BASE, session, fetchFn: async (u, i) => { calls.push(u); return (backendFetch ?? (async () => ({ ok: true, status: 200, text: async () => '{"members":[]}', json: async () => ({ members: [] }) })))(u, i) }, log: () => {}, prepare: () => hooks.login?.prepare(), onSignedOut: code => hooks.login?.expireFromBackend(code) })
  const login = createWebLogin({ session, store, base: BASE, anon: 'anon', fetchFn: (u, i) => fetchFn(u, i), page, backend, locks: mutex(), now: k.now, timers: noTimers, log: () => {} })
  hooks.login = login
  return { login, session, store, state, page, backend, k, local, sess, calls }
}

const tokenOk = (extra = {}) => async () => ({ status: 200, json: async () => ({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, ...extra }) })

test('#4400 開始登入：帶去授權網址、回來的位址是目前這一頁，暫存放在這個分頁', async () => {
  const r = rig()
  await r.login.login('google')
  assert.equal(r.state.assigned.length, 1)
  const url = new URL(r.state.assigned[0])
  assert.equal(url.pathname, '/auth/v1/authorize')
  assert.match(url.searchParams.get('redirect_to'), /^https:\/\/app\.example\.test\/pages\/list\/list\.html\?state=/)
  assert.equal(r.sess.has(BROWSER_LOGIN_STASH), true)
  await assert.rejects(() => r.login.login('evil'), /不支援/)
})

test('#4400 登入回來：換到權杖就登入、存起來、網址上的參數清掉；再開頁不用重登', async () => {
  const r = rig()
  await r.login.login('github')
  const state = new URL(r.state.assigned[0]).searchParams.get('redirect_to').split('state=')[1]
  r.state.search = `?state=${state}&code=abc`
  const login = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: r.page, backend: r.backend, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await login.boot()
  assert.equal(r.session.token(), 'AT')
  assert.equal(r.state.cleaned, 1)
  assert.equal(r.store.load().refresh, 'RT')
  assert.deepEqual(login.status(), { signed_in: true, email: '', reason: '', failure: '' })
  const again = createWebSession({ storage: r.local })
  const login2 = createWebLogin({ session: again, store: createCredentialStore({ storage: r.local, now: r.k.now }), base: BASE, anon: 'anon', fetchFn: tokenOk(), page: { ...r.page, search: () => '' }, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await login2.boot()
  assert.equal(again.token(), 'AT')
})

test('#4400 登入回來失敗：state 對不上、被取消、換不到權杖各有白話字，不登入', async () => {
  for (const [search, code] of [['?state=x&code=abc', 'state'], ['?state=x&error=access_denied', 'state']]) {
    const r = rig({ search })
    await r.login.boot()
    assert.equal(r.session.signedIn(), false)
    assert.equal(r.login.status().failure, LOGIN_FAILED_TEXT[code])
    assert.equal(r.state.cleaned, 1)
  }
  const r = rig()
  await r.login.login('google')
  const state = new URL(r.state.assigned[0]).searchParams.get('redirect_to').split('state=')[1]
  r.state.search = `?state=${state}&code=abc`
  const bad = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: async () => ({ status: 400, json: async () => ({}) }), page: r.page, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await bad.boot()
  assert.equal(r.session.signedIn(), false)
  assert.equal(bad.status().failure, LOGIN_FAILED_TEXT.token)
})

test('#4400 任何請求回 401：清掉本機登入與憑證、狀態說明「已登出，請重新登入」；拿掉處理會讓憑證留著', async () => {
  const r = rig({ backendFetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }) })
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  await r.login.boot()
  assert.equal(r.session.signedIn(), true)
  await assert.rejects(() => r.backend.call('list'), e => e.code === 'auth:signed_out')
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.store.load(), null)
  assert.equal(r.local.has('asnBrowserCredential'), false)
  assert.deepEqual(r.login.status(), { signed_in: false, email: '', reason: SIGNED_OUT_NOTICE, failure: '' })
})

test('#7942 同一帳號登入太多個瀏覽器：回到登入畫面、說要先登出哪裡；一般的太頻繁不登出', async () => {
  const held = { access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 }
  const answer = error => async () => ({ ok: false, status: 429, json: async () => ({ error }) })
  const full = rig({ backendFetch: answer(WEB_FULL_CODE) })
  full.store.save(held)
  await full.login.boot()
  await assert.rejects(() => full.backend.call('whoami'))
  assert.deepEqual(full.login.status(), { signed_in: false, email: '', reason: WEB_FULL_NOTICE, failure: '' })
  const dir = new URL('../../../supabase/migrations/', import.meta.url)
  const caps = fs.readdirSync(dir).sort().flatMap(f => [...fs.readFileSync(new URL(f, dir), 'utf8').matchAll(/kind = 'web'\) >= (\d+)/g)].map(m => m[1]))
  assert.ok(caps.length > 0, '找得到後台的上限')
  assert.ok(WEB_FULL_NOTICE.includes(`在 ${caps.at(-1)} 個瀏覽器`), '文案的數字跟後台一樣')
  assert.match(fs.readFileSync(new URL('../../../supabase/functions/_shared/web_session.ts', import.meta.url), 'utf8'), new RegExp(`WEB_FULL = "${WEB_FULL_CODE}"`))
  const busy = rig({ backendFetch: answer('rate_limited') })
  busy.store.save(held)
  await busy.login.boot()
  await assert.rejects(() => busy.backend.call('list'), /太頻繁/)
  assert.equal(busy.session.signedIn(), true)
})

test('#4400 被別的分頁登出或放超過期限：下一個請求前就發現，清掉並說明，不打後台', async () => {
  const r = rig()
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  await r.login.boot()
  r.local.removeItem('asnBrowserCredential')
  await assert.rejects(() => r.backend.call('list'), e => e.code === 'auth:signed_out')
  assert.equal(r.calls.length, 0)
  assert.equal(r.login.status().reason, SIGNED_OUT_NOTICE)
  const idle = rig()
  idle.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  await idle.login.boot()
  idle.k.set(1000 + IDLE_MAX_MS + 5)
  await assert.rejects(() => idle.backend.call('list'), e => e.code === 'auth:signed_out')
  assert.equal(idle.calls.length, 0)
})

test('#4400 快到期時請求前先續期，用新憑證打後台；續期被拒就登出', async () => {
  let seen = ''
  const r = rig({ fetchFn: tokenOk({ access_token: 'AT2', refresh_token: 'RT2' }), backendFetch: async (_u, init) => { seen = init.headers['x-asn-user']; return { ok: true, status: 200, text: async () => '{"members":[]}' } } })
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 30 * 1000 })
  await r.login.boot()
  await r.backend.call('list')
  assert.equal(seen, 'Bearer AT2')
  assert.equal(r.store.load().refresh, 'RT2')
  const dead = rig({ fetchFn: async () => ({ status: 400, json: async () => ({ error: 'invalid_grant' }) }) })
  dead.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 30 * 1000 })
  await dead.login.boot()
  assert.equal(dead.session.signedIn(), false)
  assert.equal(dead.store.load(), null)
})

test('#4400 登出：通知後台登出這一個瀏覽器、清掉本機，不留說明字；後台不通也照樣登出', async () => {
  const r = rig()
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  await r.login.boot()
  await r.login.logout()
  assert.deepEqual(r.calls, [`${BASE}?action=web_logout`])
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.store.load(), null)
  assert.equal(r.login.status().reason, '')
  const down = rig({ backendFetch: async () => { throw new Error('offline') } })
  down.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  await down.login.boot()
  await down.login.logout()
  assert.equal(down.session.signedIn(), false)
  assert.equal(down.store.load(), null)
})

test('#4400 網頁主機：啟動資訊在登入判斷完才回，沒登入要登入、登入了不用；登入狀態帶說明字；登入登出轉給登入模組', async () => {
  const out = rig()
  const host = createWebHost({ auth: out.login, version: '1.2.3', storage: memory() })
  const info = await host.invoke('startup_info')
  assert.equal(info.needs_login, true)
  assert.equal(info.version, '1.2.3')
  assert.equal(info.node, '')
  assert.equal(info.can_skip_login, false)
  assert.equal(info.shot, false)
  const inn = rig()
  inn.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  const h2 = createWebHost({ auth: inn.login, version: '1', storage: memory() })
  assert.equal((await h2.invoke('startup_info')).needs_login, false)
  assert.equal((await h2.invoke('auth_status')).signed_in, true)
  await h2.invoke('auth_logout')
  assert.equal((await h2.invoke('auth_status')).signed_in, false)
  await host.invoke('auth_login', { provider: 'google' })
  assert.equal(out.state.assigned.length, 1)
  const none = createWebHost({ storage: memory() })
  assert.equal((await none.invoke('startup_info')).needs_login, true)
  await assert.rejects(() => none.invoke('auth_login', { provider: 'google' }), /還沒有這個功能/)
})

test('#4400 登入中途續期被拒：登出並說明；用過就把最後使用時間往後推；開頁判斷只做一次', async () => {
  let refreshCalls = 0
  const r = rig({ fetchFn: async () => { refreshCalls += 1; return { status: 400, json: async () => ({ error: 'invalid_grant' }) } } })
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 300 * 1000 })
  await Promise.all([r.login.boot(), r.login.boot()])
  assert.equal(r.session.signedIn(), true)
  assert.equal(refreshCalls, 0)
  r.k.set(1000 + 61 * 1000)
  await r.backend.call('list').catch(() => {})
  assert.equal(JSON.parse(r.local.getItem('asnBrowserCredential')).lastUsedAt, 1000 + 61 * 1000)
  r.k.set(1000 + 250 * 1000)
  await assert.rejects(() => r.backend.call('list'), e => e.code === 'auth:signed_out')
  assert.equal(refreshCalls, 1)
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.login.status().reason, SIGNED_OUT_NOTICE)
})

test('#4400 登入被清掉當下通知畫面回到登入；說明記在分頁暫存，重新整理也還在，重新登入就清掉', async () => {
  const r = rig({ backendFetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }) })
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  const host = createWebHost({ auth: r.login, version: '1', storage: memory(), backend: r.backend })
  const heard = []
  await host.listen('asn:web-signed-out', p => heard.push(p))
  await r.login.boot()
  assert.deepEqual(heard, [])
  await assert.rejects(() => host.invoke('relay_list'), e => e.code === 'auth:signed_out')
  assert.equal(heard.length, 1)
  const reloaded = createWebLogin({ session: createWebSession({ storage: r.local }), store: createCredentialStore({ storage: r.local, now: r.k.now }), base: BASE, anon: 'anon', fetchFn: tokenOk(), page: r.page, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await reloaded.boot()
  assert.equal(reloaded.status().reason, SIGNED_OUT_NOTICE)
  assert.equal((await createWebHost({ auth: reloaded, storage: memory() }).invoke('auth_status')).notice, SIGNED_OUT_NOTICE)
  await reloaded.login('google')
  assert.equal(reloaded.status().reason, '')
  assert.equal(r.sess.has('asnWebLoginNotice'), false)
})

test('#4400 登入狀態把登入失敗說明帶給畫面；只帶 error 的回來網址也當成登入回來並清參數', async () => {
  const r = rig({ search: '?error=access_denied&error_description=x' })
  const host = createWebHost({ auth: r.login, storage: memory() })
  const st = await host.invoke('auth_status')
  assert.equal(st.signed_in, false)
  assert.equal(st.failure, LOGIN_FAILED_TEXT.denied)
  assert.equal(r.state.cleaned, 1)
  assert.equal(r.state.search, '')
})

test('#7380 瀏覽器擋了網站資料或空間滿了：說明要怎麼做，不跳走，也不露出程式的英文', async () => {
  const full = { getItem: () => null, removeItem() {}, setItem() { throw new Error('The quota has been exceeded.') } }
  for (const storage of [null, full]) {
    const r = rig()
    const went = []
    const login = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: { ...r.page, session: storage, assign: u => went.push(u) }, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
    await assert.rejects(login.login('google'), { message: LOGIN_CANNOT_STORE })
    assert.deepEqual(went, [])
  }
  assert.match(LOGIN_CANNOT_STORE, /允許 Cookie 和網站資料/)
})

test('#7380 登入頁按登入、瀏覽器存不了網站資料：畫面是中文說明，程式的英文只進記錄', async () => {
  const broken = { getItem: () => null, removeItem() {}, setItem() { throw new Error('QuotaExceededError: The quota has been exceeded.') } }
  for (const [storage, raw] of [[null, /null/], [broken, /quota has been exceeded/]]) {
    const r = rig()
    const login = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: { ...r.page, session: storage }, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
    const logged = [], warn = console.warn
    console.warn = (...a) => logged.push(a.join(' '))
    const m = mountComponent(AsnWebLoginGate, { start: key => login.login(key) })
    try {
      await m.trigger(m.findByText('用 Google 登入'), 'click')
      for (let i = 0; i < 50 && !m.find('[role="alert"]'); i++) { await new Promise(res => setTimeout(res, 0)); await m.nextTick() }
      assert.ok(m.find('[role="alert"]'), '要看得到說明')
      const shown = m.find('[role="alert"]').textContent.trim()
      assert.equal(shown, LOGIN_CANNOT_STORE)
      assert.doesNotMatch(shown, /null|object|quota|setItem/i)
      assert.ok(logged.some(l => raw.test(l)), '原本的錯誤要寫進記錄')
      assert.deepEqual(r.state.assigned, [])
    } finally { console.warn = warn; m.unmount() }
  }
})

for (const [what, blocked] of [['分頁暫存和本機都不讓存', ['sess', 'local']], ['只有分頁暫存不讓存', ['sess']], ['只有本機不讓存', ['local']]]) {
  test(`#7599 瀏覽器${what}：打開就說原因，按登入不會跳出去，也不會顯示英文`, async () => {
    const r = rig()
    for (const k of blocked) for (const m of ['getItem', 'setItem', 'removeItem']) r[k][m] = () => { throw new DOMException('The operation is insecure.', 'SecurityError') }
    await r.login.boot()
    assert.equal(r.login.status().failure, LOGIN_CANNOT_STORE)
    await assert.rejects(() => r.login.login('google'), { message: LOGIN_CANNOT_STORE })
    assert.deepEqual(r.state.assigned, [])
    r.state.search = '?state=x&code=abc'
    const back = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: r.page, backend: r.backend, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
    await back.boot()
    assert.equal(back.status().failure, LOGIN_CANNOT_STORE, '從 Google 回來也說同一個原因')
    assert.equal(r.session.signedIn(), false)
  })
}

test('#7599 瀏覽器整個不給網站資料：打開登入頁就看得到說明，只有一則', async () => {
  const r = rig()
  for (const m of ['getItem', 'setItem', 'removeItem']) r.local[m] = () => { throw new DOMException('The operation is insecure.', 'SecurityError') }
  const login = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: { ...r.page, session: null }, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await login.boot()
  const m = mountComponent(AsnWebLoginGate, { failure: login.status().failure, start: key => login.login(key) })
  try { assert.deepEqual(m.findAll('[role="alert"]').map(e => e.textContent.trim()), [LOGIN_CANNOT_STORE]) } finally { m.unmount() }
})

test('#7599 去 Google 登入的時候本機變成存不了：回來不當成登入成功，說明原因', async () => {
  const r = rig()
  await r.login.login('google')
  const state = new URL(r.state.assigned[0]).searchParams.get('redirect_to').split('state=')[1]
  r.state.search = `?state=${state}&code=abc`
  r.local.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError') }
  const back = createWebLogin({ session: r.session, store: r.store, base: BASE, anon: 'anon', fetchFn: tokenOk(), page: r.page, backend: r.backend, locks: mutex(), now: r.k.now, timers: noTimers, log: () => {} })
  await back.boot()
  assert.deepEqual([r.session.signedIn(), back.status().failure], [false, LOGIN_CANNOT_STORE])
})

test('#7599 讓存資料的瀏覽器：檢查完不留東西，也不動原本的登入和說明', async () => {
  const r = rig()
  await r.login.boot()
  assert.deepEqual(r.login.status(), { signed_in: false, email: '', reason: '', failure: '' })
  assert.equal(r.local.has('asnBrowserCredential'), false)
  assert.equal(r.sess.has('asnWebLoginNotice'), false)
  r.store.save({ access: 'AT', refresh: 'RT', expiresAt: 9e9 })
  assert.equal(r.store.works(), true)
  assert.equal(r.store.load().access, 'AT')
})
