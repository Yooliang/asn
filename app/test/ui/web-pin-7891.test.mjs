import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WEB_USED_KEY, createIdleWatch } from '../../ui/lib/web/web-idle-watch.mjs'
import { LAPSED_NOTICE, LOCK_NOTICE, LOCK_WAIT_MS, SIGNED_OUT_NOTICE, WEB_FULL_NOTICE, createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createCredentialStore, CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { SUSPENDED_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { PIN_TEXT, pinAnswer, pinDigits, pinField, pinState, waitText } from '../../ui/lib/web/web-pin.mjs'

const HOUR = 3_600_000
const box = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

function server({ pin = null } = {}) {
  const s = { pin, open: new Set(), asked: [], sent: [], by: null, cut: false, off: false, down: false, wrong: 0 }
  const state = token => (s.pin === null ? { pin: 'create' } : s.open.has(token) ? {} : s.wait ? { pin: 'wait', seconds: s.wait } : { pin: 'enter' })
  s.fetch = async (url, init) => {
    const action = new URL(url).searchParams.get('action'), token = init.headers['x-asn-user'].slice(7), body = init.body ? JSON.parse(init.body) : {}
    s.asked.push(action)
    if (s.down) throw new Error('offline')
    if (s.full) return json({ error: 'web_full' }, 429)
    if (s.suspended) return json({ error: 'tenant_inactive' }, 403)
    if (s.off) return ['web_lock', 'web_pin_set', 'web_pin_open'].includes(action) ? json({ error: 'web_forbidden' }, 403) : json({})
    if (action === 'web_lock') { s.open.delete(token); return json({ ok: true, ...state(token) }) }
    if (action === 'web_logout') return json({ ok: true })
    if (action === 'web_pin_set') { s.sent.push(body.client_id); if (s.pin === body.pin && s.by === body.client_id) { s.open.add(token); return json({ ok: true }) } if (body.forgot && s.pin !== null && s.stale) return json({ error: 'pin_stale' }, 409); if (s.pin !== null && !body.forgot) return json({ error: 'pin_exists' }, 409); s.pin = body.pin; s.by = body.client_id; s.open.add(token); if (s.cut) { s.cut = false; throw new Error('offline') } return json({ ok: true }) }
    if (action === 'web_pin_open') { if (s.pin === null) return json({ error: 'no_pin' }, 409); if (body.pin !== s.pin) return json({ error: 'pin_wrong', left: 4 - s.wrong++ }, 403); s.open.add(token); return json({ ok: true }) }
    const need = state(token)
    return need.pin ? json({ error: 'web_pin', ...need }, 403) : json({ sessions: [] })
  }
  return s
}

function tab(srv, { storage = box(), clock = { t: 1e12 }, signedIn = true, search = '', sess = box() } = {}) {
  const heard = {}, waits = []
  const w = { storage, clock, sess, reloads: 0, cleared: 0 }
  const now = () => clock.t
  const store = createCredentialStore({ storage, now })
  if (signedIn && !storage.getItem(CREDENTIAL_KEY)) store.save({ access: 'a.b.c', refresh: 'r', expiresAt: clock.t + 1000 * HOUR })
  const session = createWebSession({ storage })
  const timers = { setTimeout: (fn, ms) => { waits.push({ fn, ms }); return waits.length }, clearTimeout: () => {}, setInterval: fn => { w.tick = fn } }
  const idle = createIdleWatch({ session, storage, now, timers, win: { addEventListener: (e, fn) => { (heard[e] ??= []).push(fn) } }, log: () => {} })
  let login = null
  const backend = createBackend({ base: 'https://x.test', session, log: () => {}, fetchFn: srv.fetch, prepare: async action => { await idle.check(); await login.prepare(action) }, onSignedOut: code => login.expireFromBackend(code), onPin: d => login.pinFromBackend(d) })
  login = createWebLogin({ session, store, base: 'https://x.test', anon: 'k', fetchFn: async () => json({ access_token: 'n.e.w', refresh_token: 'r', expires_in: 3600 }), page: { session: sess, search: () => search, clean: () => {}, reload: () => { w.reloads++ }, cover: () => { w.covered = (w.covered ?? 0) + 1 }, assign: url => { w.went = url }, origin: () => 'https://w.test', pathname: () => '/' }, backend, idle, locks: null, now, timers, log: () => {}, onLogout: () => { w.cleared++ } })
  idle.start({ readMinutes: async () => 240, lock: login.lock, opened: login.pinOpened })
  return Object.assign(w, {
    session, backend, login, idle, host: createWebHost({ backend, auth: login, storage }),
    fire: (e, ev = {}) => { for (const fn of heard[e] ?? []) fn(ev) },
    boot: async () => { await login.boot(); await settle() },
    pass: async ms => { clock.t += ms; w.tick(); await settle() },
    late: async () => { waits.filter(x => x.ms === LOCK_WAIT_MS).forEach(x => x.fn()); await settle() },
    again: async (o = {}) => { const t = tab(srv, { storage, clock, signedIn: false, ...o }); await t.boot(); return t },
  })
}

test('#7891 已經登入、後台要求 PIN：第一個請求被擋就重開，停在建立；建好就能用，登入還在', async () => {
  const srv = server(), w = tab(srv); await w.boot()
  assert.equal(w.session.signedIn(), true)
  await assert.rejects(w.backend.call('web_sessions_list'), { code: 'web:pin' })
  assert.equal(w.session.signedIn(), false); assert.equal(w.reloads, 1)
  const gate = await w.again()
  assert.equal((await gate.host.invoke('startup_info')).needs_login, true)
  assert.equal((await gate.host.invoke('auth_status')).pin.kind, 'create')
  await gate.host.invoke('web_pin_save', { pin: '482913' }); assert.equal(gate.reloads, 1)
  const app = await w.again()
  assert.equal(app.session.signedIn(), true); assert.equal('pin' in await app.host.invoke('auth_status'), false)
  assert.deepEqual(await app.backend.call('web_sessions_list'), { sessions: [] })
})

test('#7891 時間到就鎖住：不登出，輸入對的 PIN 回來；重新整理、開新分頁都還是要輸入', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  assert.deepEqual(srv.asked, ['web_lock']); assert.equal(w.session.signedIn(), false); assert.equal(w.reloads, 1); assert.equal(w.covered, 1)
  assert.ok(w.storage.getItem(CREDENTIAL_KEY))
  for (let i = 0; i < 2; i++) assert.equal((await w.again()).login.status().pin.kind, 'enter')
  const gate = await w.again()
  assert.deepEqual(await gate.host.invoke('web_pin_open', { pin: '111112' }), { text: 'PIN 不對，還可以試 4 次' })
  assert.equal(gate.reloads, 0); assert.equal((await w.again()).login.status().pin.kind, 'enter')
  await gate.login.openPin('482913')
  assert.equal((await w.again()).session.signedIn(), true)
})

test('#7891 關掉分頁，隔了很久再打開：直接停在 PIN，不先放行', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot(); w.clock.t += 9 * HOUR; srv.asked.length = 0
  const next = await w.again()
  assert.equal(next.session.signedIn(), false); assert.equal(next.login.status().pin.kind, 'enter'); assert.deepEqual(srv.asked, ['web_lock'])
})

test('#7891 剛登入回來就先問 PIN，沒過之前不算登入', async () => {
  const srv = server({ pin: '482913' }), w = tab(srv, { signedIn: false })
  await w.login.login('google')
  const back = tab(srv, { signedIn: false, storage: w.storage })
  const { startBrowserLogin } = await import('../../ui/lib/account/browser-login.mjs')
  const s2 = box(); const url = await startBrowserLogin({ base: 'https://x.test', provider: 'google', storage: s2, origin: 'https://w.test', pathname: '/' })
  const state = new URL(url).searchParams.get('redirect_to').split('state=')[1]
  const login = createWebLogin({ session: back.session, store: createCredentialStore({ storage: w.storage, now: () => 1e12 }), base: 'https://x.test', anon: 'k', fetchFn: async () => json({ access_token: 'n.e.w', refresh_token: 'r', expires_in: 3600 }), page: { session: s2, search: () => `?state=${state}&code=abc`, clean: () => {}, reload: () => {} }, backend: back.backend, idle: back.idle, locks: null, now: () => 1e12, timers: { setTimeout: () => 1, clearTimeout: () => {} }, log: () => {} })
  await login.boot()
  assert.equal(login.status().pin.kind, 'enter'); assert.equal(login.status().signed_in, false); assert.equal(back.idle.sealed(), true)
})

test('#7891 鎖的時候連不上：這個帳號有 PIN 就停在 PIN；從沒聽過 PIN 的照舊回登入頁', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot(); await w.pass(4 * HOUR); const gate = await w.again(); await gate.login.openPin('482913')
  const app = await w.again(); srv.down = true; await app.pass(4 * HOUR)
  assert.equal(app.login.status().pin.kind, 'enter'); assert.equal((await w.again()).login.status().pin.kind, 'enter')
  const cold = server(); cold.down = true
  const c = tab(cold); await c.boot(); await c.pass(4 * HOUR)
  assert.equal(c.login.status().reason, LOCK_NOTICE); assert.equal(c.storage.getItem(CREDENTIAL_KEY), null)
})

test('#7891 後台沒打開：跟原本一樣，時間到回登入頁；打開過又關掉，也不會卡在 PIN', async () => {
  const srv = server(); srv.off = true
  const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  assert.deepEqual(srv.asked, ['web_lock', 'web_logout']); assert.equal(w.login.status().reason, LOCK_NOTICE)
  const was = server({ pin: '482913' }); const x = tab(was); await x.boot(); await x.pass(4 * HOUR)
  was.off = true
  const next = await x.again(); assert.equal('pin' in next.login.status(), false); assert.equal(next.login.status().reason, LOCK_NOTICE)
})

test('#7891 兩個分頁：一個鎖了另一個跟著鎖；一個輸入 PIN，另一個自己重開回來', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const a = tab(srv); await a.boot(); const b = tab(srv, { storage: a.storage, clock: a.clock }); await b.boot()
  await a.pass(4 * HOUR); b.fire('storage', { key: WEB_USED_KEY }); await settle()
  assert.equal(b.session.signedIn(), false); assert.equal(b.reloads, 1)
  const a2 = await a.again(), b2 = await a.again()
  await a2.login.openPin('482913'); b2.fire('storage', { key: WEB_USED_KEY }); assert.equal(b2.reloads, 1)
})

test('#7891 停在 PIN 時別的分頁換了憑證：不重開，打到一半的數字還在；別的分頁登出了才跟著回登入頁', async () => {
  const srv = server({ pin: '482913' }); const w = tab(srv); await w.boot(); await w.pass(4 * HOUR); const gate = await w.again()
  gate.login.storageChanged({ key: CREDENTIAL_KEY, newValue: gate.storage.getItem(CREDENTIAL_KEY) }); assert.equal(gate.reloads, 0)
  gate.storage.removeItem(CREDENTIAL_KEY); gate.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null }); assert.equal(gate.reloads, 1)
  assert.equal('pin' in (await gate.again()).login.status(), false)
})

test('#7891 停在 PIN 時按登出：告訴後台、憑證清掉、回登入頁；登入被別台登出了，輸入 PIN 也回登入頁', async () => {
  const srv = server({ pin: '482913' }); const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  const gate = await w.again(); await gate.host.invoke('auth_logout')
  assert.equal(srv.asked.at(-1), 'web_logout'); assert.equal(w.storage.getItem(CREDENTIAL_KEY), null); assert.equal(gate.reloads, 1)
  assert.deepEqual((await w.again()).login.status(), { signed_in: false, email: '', reason: '', failure: '' })
  const s2 = server({ pin: '482913' }); const x = tab(s2); await x.boot(); await x.pass(4 * HOUR); const g2 = await x.again()
  const real = s2.fetch; s2.fetch = null
  const g3 = tab({ ...s2, fetch: async (u, i) => (u.includes('web_pin_open') ? json({ error: 'unauthorized' }, 401) : real(u, i)) }, { storage: x.storage, clock: x.clock, signedIn: false }); await g3.boot()
  await g3.login.openPin('482913'); assert.equal(x.storage.getItem(CREDENTIAL_KEY), null); assert.equal(g3.reloads, 1); assert.ok(g2)
  assert.deepEqual((await g3.again({ sess: g3.sess })).login.status(), { signed_in: false, email: '', reason: SIGNED_OUT_NOTICE, failure: '' }, '說是被登出，不說很久沒有人使用')
  const y = tab(server({ pin: '482913' })); await y.boot(); await y.pass(4 * HOUR); const g4 = await y.again()
  y.storage.removeItem(CREDENTIAL_KEY); await g4.login.openPin('482913')
  assert.equal(g4.reloads, 1); assert.equal((await g4.again({ sess: g4.sess })).login.status().reason, SIGNED_OUT_NOTICE)
})

test('#7891 小工具：只收數字、全形也收；回答換成看得懂的話', () => {
  assert.equal(pinDigits('48-29 13x99'), '482913'); assert.equal(pinDigits('４８２９１３'), '482913'); assert.equal(pinDigits(null), '')
  assert.deepEqual(pinState({ pin: 'wait', seconds: 89.2 }), { kind: 'wait', seconds: 90 }); assert.equal(pinState({ pin: 'x' }), null); assert.equal(pinState(null), null)
  assert.equal(waitText(900), '錯太多次了，15 分鐘後再試'); assert.equal(waitText(5), '錯太多次了，1 分鐘後再試')
  assert.deepEqual(pinAnswer({ backendCode: 'pin_wait', data: { seconds: 900 } }), { kind: 'wait', seconds: 900 })
  assert.deepEqual(pinAnswer({ backendCode: 'no_pin' }), { kind: 'create' }); assert.deepEqual(pinAnswer({ backendCode: 'pin_exists' }), { kind: 'enter', text: PIN_TEXT.exists }); assert.equal(pinAnswer(new Error('x')), null)
})

test('#7891 走即時連線時被要求 PIN：改走 HTTPS 問清楚要建立還是輸入；PIN 自己的動作不走即時連線', async () => {
  const asked = [], pins = [], session = createWebSession({ storage: box() }); session.setToken('a.b.c')
  const line = { request: async () => { asked.push('連線'); return { status: 403, body: { error: 'web_pin' } } } }
  const backend = createBackend({ base: 'https://x.test', session, log: () => {}, uplink: () => line, onPin: d => pins.push(d.pin), fetchFn: async url => { asked.push(new URL(url).searchParams.get('action')); return json(asked.at(-1) === 'web_lock' ? { ok: true } : { error: 'web_pin', pin: 'enter' }, asked.at(-1) === 'web_lock' ? 200 : 403) } })
  await assert.rejects(backend.call('send', { body: {} }), { code: 'web:pin' })
  assert.deepEqual(asked, ['連線', 'send']); assert.deepEqual(pins, ['enter'])
  asked.length = 0; await backend.call('web_lock', { body: {}, token: 'x.y.z' }); assert.deepEqual(asked, ['web_lock'])
})

test('#7891 PIN 的格子不是密碼欄，瀏覽器才不會存起來自動填；遮不住字的瀏覽器才退回密碼欄', () => {
  assert.deepEqual(pinField({ supports: (k, v) => k === '-webkit-text-security' && v === 'disc' }), { type: 'text', class: 'pin-mask' })
  assert.deepEqual(pinField({ supports: () => false }), { type: 'password' })
  assert.deepEqual(pinField(undefined), { type: 'password' })
})

test('#7891 用 LINE 登入的帳號設 PIN：後台不收，畫面講白話', () => {
  assert.deepEqual(pinAnswer({ backendCode: 'pin_free' }), { text: '用 LINE 登入的帳號不用設 PIN' })
})

const signBack = async (w, srv) => {
  const at = await w.again({ sess: w.sess }); assert.equal('pin' in at.login.status(), false)
  await at.login.login('google')
  const search = new URL(new URL(at.went).searchParams.get('redirect_to')).search + '&code=abc'
  return { at, back: await w.again({ sess: w.sess, search }) }
}

test('#7891 忘記 PIN：按了就登出、回登入頁說明；重新登入後設新的，舊的不能用；說明只留到設好', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  const gate = await w.again({ sess: w.sess }); srv.asked.length = 0
  await gate.host.invoke('web_pin_forgot')
  assert.deepEqual(srv.asked, ['web_logout']); assert.equal(w.storage.getItem(CREDENTIAL_KEY), null); assert.equal(gate.reloads, 1)
  const { at, back } = await signBack(w, srv)
  assert.equal(at.reloads, 0); assert.equal(back.session.signedIn(), false); assert.equal(back.login.status().pin.kind, 'forgot')
  assert.equal((await w.again({ sess: w.sess })).login.status().pin.kind, 'forgot', '重新整理還是停在設新的')
  assert.equal((await w.again()).login.status().pin.kind, 'enter', '別的分頁照舊要輸入')
  await back.host.invoke('web_pin_save', { pin: '739156' })
  assert.equal(srv.pin, '739156'); assert.equal((await w.again({ sess: w.sess })).session.signedIn(), true)
  srv.open.clear(); const late = await w.again({ sess: w.sess }); await assert.rejects(late.backend.call('web_sessions_list'), { code: 'web:pin' })
  assert.equal((await w.again({ sess: w.sess })).login.status().pin.kind, 'enter', '下次鎖住是輸入，不是再設一次')
})

test('#8526 建立 PIN 送出時斷線：同一頁再按帶同一個編號就算成功；換一次新的建立就換編號', async () => {
  const srv = server(), w = tab(srv); await w.boot(); await assert.rejects(w.backend.call('web_sessions_list'), { code: 'web:pin' })
  const gate = await w.again({ sess: w.sess }); assert.equal(gate.login.status().pin.kind, 'create')
  srv.cut = true
  await assert.rejects(gate.host.invoke('web_pin_save', { pin: '482913' }))
  await gate.host.invoke('web_pin_save', { pin: '482913' })
  assert.equal(srv.pin, '482913')
  const [first, second] = srv.sent
  assert.equal(srv.sent.length, 2); assert.ok(first); assert.equal(second, first)
  srv.pin = null; srv.open.clear()
  const next = await w.again({ sess: w.sess }); await assert.rejects(next.backend.call('web_sessions_list'), { code: 'web:pin' })
  await (await w.again({ sess: w.sess })).host.invoke('web_pin_save', { pin: '482913' })
  assert.equal(srv.sent.length, 3); assert.ok(srv.sent[2]); assert.notEqual(srv.sent[2], first)
})

test('#8526 忘記 PIN 送出時斷線：再按、重新整理後再按都帶同一個編號就算成功；再忘記一次就換編號', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot()
  const forget = async () => {
    await w.pass(4 * HOUR); srv.open.clear()
    const gate = await w.again({ sess: w.sess }); await gate.host.invoke('web_pin_forgot')
    const { back } = await signBack(w, srv); assert.equal(back.login.status().pin.kind, 'forgot')
    return back
  }
  const back = await forget()
  srv.cut = true
  await assert.rejects(back.host.invoke('web_pin_save', { pin: '739156' }))
  srv.cut = true; srv.by = null
  await assert.rejects(back.host.invoke('web_pin_save', { pin: '739156' }))
  await (await w.again({ sess: w.sess })).host.invoke('web_pin_save', { pin: '739156' })
  const [first, ...rest] = srv.sent
  assert.ok(first); assert.deepEqual(rest, [first, first])
  await (await forget()).host.invoke('web_pin_save', { pin: '204867' })
  assert.equal(srv.pin, '204867'); assert.equal(srv.sent.length, 4); assert.ok(srv.sent[3]); assert.notEqual(srv.sent[3], first)
})

test('#7891 忘記 PIN：登入後隔太久，後台不收就退回輸入；改按登出就不再算忘記；按之前先看得到說明', async () => {
  const srv = server({ pin: '482913' }); const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  await (await w.again({ sess: w.sess })).login.forgotPin()
  assert.match((await w.again({ sess: w.sess })).login.status().reason, /重新登入後，就能設一組新的 PIN/)
  const { back } = await signBack(w, srv); srv.stale = true
  const said = await back.host.invoke('web_pin_save', { pin: '739156' }); assert.equal(said.kind, 'enter'); assert.match(said.text, /忘記 PIN/); assert.equal(srv.pin, '482913')
  assert.equal((await w.again({ sess: w.sess })).login.status().pin.kind, 'enter')
  await (await w.again({ sess: w.sess })).login.forgotPin(); const two = (await signBack(w, srv)).back; assert.equal(two.login.status().pin.kind, 'forgot')
  await two.host.invoke('auth_logout'); assert.equal((await signBack(w, srv)).back.login.status().pin.kind, 'enter')
  await (await w.again({ sess: w.sess })).login.forgotPin(); const three = (await signBack(w, srv)).back; assert.equal(three.login.status().pin.kind, 'forgot')
  srv.full = true; await three.login.setPin('739156'); srv.full = false
  assert.equal((await signBack(w, srv)).back.login.status().pin.kind, 'enter', '設到一半被登出，也不再算忘記')
})

test('#7891 打到一半的字：鎖住、輸入 PIN、忘記 PIN 都留著；停在 PIN 時按登出就清掉', async () => {
  const srv = server({ pin: '482913' }), w = tab(srv); srv.open.add('a.b.c'); await w.boot()
  await w.pass(5 * HOUR); assert.equal(w.session.signedIn(), false); assert.equal(w.cleared, 0)
  const back = await w.again(); await back.login.openPin('482913'); assert.equal(back.cleared, 0)
  await back.boot(); await back.pass(5 * HOUR)
  const forgot = await w.again(); await forgot.login.forgotPin(); assert.equal(forgot.cleared, 0)
  const v = tab(srv); srv.open.add('a.b.c'); await v.boot(); await v.pass(5 * HOUR)
  const out = await v.again(); await out.login.logout(); assert.equal(out.cleared, 1); assert.equal(out.storage.getItem(CREDENTIAL_KEY), null)
})

for (const [what, flag, said] of [['登入第 11 個瀏覽器', 'full', WEB_FULL_NOTICE], ['停用中', 'suspended', SUSPENDED_TEXT]]) {
  test(`#7942 有 PIN 的帳號${what}：回登入頁說原因，不停在 PIN；停在 PIN 時才這樣的也一樣`, async () => {
    const srv = server({ pin: '482913' }), before = tab(srv, { signedIn: false }); before.idle.knowPin('enter'); srv[flag] = true
    await before.login.login('google')
    const state = new URL(before.went).searchParams.get('redirect_to').split('state=')[1]
    const w = await before.again({ sess: before.sess, search: `?state=${state}&code=abc` })
    assert.equal('pin' in w.login.status(), false); assert.equal(w.session.signedIn(), true)
    await assert.rejects(w.backend.call('whoami'))
    assert.equal(w.session.signedIn(), false); assert.equal(w.login.status().reason, said)
    srv[flag] = false
    const back = tab(srv); await back.boot(); await back.pass(4 * HOUR)
    const gate = await back.again(); assert.equal(gate.login.status().pin.kind, 'enter')
    srv[flag] = true; await gate.login.openPin('482913')
    assert.equal(gate.reloads, 1); assert.equal((await gate.again({ sess: gate.sess })).login.status().reason, said)
  })
}

test('#8294 停在 PIN 的時候登入到期：重新整理、再重新整理、另一個分頁都說到期的原因，不說很久沒人使用', async () => {
  const DAY = 24 * HOUR
  for (const [used, away, why] of [[13, DAY, LAPSED_NOTICE.login_max], [1, 8 * DAY, LAPSED_NOTICE.idle_max]]) {
    const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
    const w = tab(srv); await w.boot()
    for (let d = 0; d < used; d++) { w.clock.t += DAY; w.idle.begin(); await w.login.prepare('whoami') }
    await w.pass(5 * HOUR)
    const gate = await w.again(), typed = await w.again()
    assert.equal(gate.login.status().pin.kind, 'enter')
    const oldValue = w.storage.getItem(CREDENTIAL_KEY)
    w.clock.t += away
    for (let i = 0; i < 2; i++) {
      const s = (await w.again({ sess: w.sess })).login.status()
      assert.deepEqual([s.signed_in, s.reason, s.pin], [false, why, undefined])
    }
    gate.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
    assert.equal(gate.reloads, 1); assert.equal((await w.again({ sess: gate.sess })).login.status().reason, why)
    w.storage.setItem(CREDENTIAL_KEY, oldValue)
    await typed.login.openPin('482913'); assert.equal((await w.again({ sess: typed.sess })).login.status().reason, why)
  }
})

test('#8294 停在 PIN 的時候別的分頁按登出：照舊，不說到期', async () => {
  const srv = server({ pin: '482913' }); srv.open.add('a.b.c')
  const w = tab(srv); await w.boot(); await w.pass(4 * HOUR)
  const gate = await w.again(), oldValue = w.storage.getItem(CREDENTIAL_KEY)
  w.storage.removeItem(CREDENTIAL_KEY)
  gate.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.equal(gate.reloads, 1); assert.equal((await w.again()).login.status().reason, LOCK_NOTICE)
})
