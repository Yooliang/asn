import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, tokenOf, withEnv } from './_relay_entry.mjs'
import { mountComponent } from '../../app/test/helpers/render.mjs'
import { waitFor } from '../../app/test/helpers/wait-for.mjs'
import { createCredentialStore } from '../../app/ui/lib/account/browser-credential.mjs'
import { createBackend } from '../../app/ui/lib/web/web-backend.mjs'
import { createIdleWatch } from '../../app/ui/lib/web/web-idle-watch.mjs'
import { LOCK_TITLE, createWebLogin } from '../../app/ui/lib/web/web-login.mjs'
import { PIN_TEXT } from '../../app/ui/lib/web/web-pin.mjs'
import { createWebSession } from '../../app/ui/lib/web/web-session.mjs'
import { mountWebLogin } from '../../app/ui/pages/list/web-login-mount.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = '482913', B = '739105', C = '260847'

closeAtEnd()

const box = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

async function world(t) {
  withEnv(t, { ASN_WEB_PIN: '1' })
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().map(f => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明');`]))
  const w = await relayWorld(db)
  const net = { cut: '' }
  net.fetch = async (url, init) => {
    const u = new URL(url), headers = new Headers(init.headers)
    headers.set('origin', 'https://web.test')
    const r = await w.handle(new Request(`http://relay.test/relay${u.search}`, { method: init.method ?? 'POST', headers, body: init.body }))
    if (net.cut !== u.searchParams.get('action')) return r
    net.cut = ''
    throw new TypeError('Failed to fetch')
  }
  return { db, net, sent: async () => (await db.query(`select count(*)::int n from relay.account_events where event like 'web_pin%'`)).rows[0].n }
}

function browser(net) {
  const storage = box(), sess = box(), now = () => Date.now()
  const signIn = n => createCredentialStore({ storage, now }).save({ access: tokenOf(U1, S(n)), refresh: 'r', expiresAt: Date.now() + 1e9 })
  const open = async () => {
    const tab = { reloads: 0 }
    const store = createCredentialStore({ storage, now }), session = createWebSession({ storage })
    const timers = { setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0 }
    const idle = createIdleWatch({ session, storage, now, timers, win: { addEventListener: () => {} }, log: () => {} })
    let login = null
    const backend = createBackend({ base: 'https://x.test', session, log: () => {}, fetchFn: net.fetch, prepare: a => login.prepare(a), onSignedOut: c => login.expireFromBackend(c), onPin: d => login.pinFromBackend(d) })
    const page = { session: sess, search: () => '', clean: () => {}, reload: () => { tab.reloads++ }, cover: () => {}, assign: () => {}, origin: () => 'https://w.test', pathname: () => '/' }
    login = createWebLogin({ session, store, base: 'https://x.test', anon: 'k', fetchFn: async () => assert.fail('不該續期'), page, backend, idle, locks: null, now, timers, log: () => {} })
    idle.start({ readMinutes: async () => 240, lock: login.lock, opened: login.pinOpened })
    await login.boot()
    return Object.assign(tab, { login, use: () => backend.call('web_sessions_list').then(() => true, () => false) })
  }
  const openLocked = async () => { await (await open()).use(); return await open() }
  return { signIn, open, openLocked }
}

async function gate(t, tab) {
  const env = mountComponent({ render: () => null }), doc = env.document
  const host = doc.createElement('div'); host.id = 'app'; doc.body.appendChild(host)
  const app = await mountWebLogin({ vue: env.Vue, auth: { status: async () => tab.login.status(), logout: async () => {} }, pins: { save: v => tab.login.setPin(v), open: v => tab.login.openPin(v), forgot: () => tab.login.forgotPin() } })
  const root = () => doc.querySelector('#web-login')
  t.after(() => { app.unmount(); env.unmount() })
  const until = (cond, what) => waitFor(cond, { what })
  const type = async pin => {
    await until(() => root().querySelector('input') && !root().querySelector('input').disabled, '輸入格可以打字')
    for (const el of root().querySelectorAll('input')) { el.value = pin; el.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await env.nextTick() }
  }
  return {
    until, text: () => root().textContent.replace(/\s+/g, ' '),
    fill: async (pin, label) => { await type(pin); [...root().querySelectorAll('button')].find(b => b.textContent.trim() === label).click() },
    failed: () => /連不上/.test(root().querySelector('[role=alert]')?.textContent ?? ''),
  }
}

async function firstTime(t) {
  const s = await world(t), b = browser(s.net)
  b.signIn(1)
  const tab = await b.openLocked()
  return { s, b, tab, g: await gate(t, tab) }
}

async function afterForgot(t) {
  const s = await world(t), b = browser(s.net)
  b.signIn(1)
  await (await b.openLocked()).login.setPin(A)
  await (await b.open()).login.lock()
  await (await b.open()).login.forgotPin()
  b.signIn(2)
  const tab = await b.openLocked()
  return { s, b, tab, g: await gate(t, tab) }
}

test('#8492 網頁第一次建立 PIN：回應斷掉再按建立，直接打開，只設一次', { skip }, async t => {
  const { s, b, tab, g } = await firstTime(t)
  assert.match(g.text(), /建立 PIN/)
  s.net.cut = 'web_pin_set'
  await g.fill(B, '建立')
  await g.until(g.failed, '說連不上')
  assert.match(g.text(), /建立 PIN/)
  await g.fill(B, '建立')
  await g.until(() => tab.reloads === 1, '重新整理打開')
  const after = await b.open()
  assert.deepEqual([await after.use(), after.login.status().pin, await s.sent()], [true, undefined, 1])
})

test('#8492 網頁第一次建立 PIN：斷線後改打別組，說已經有 PIN、輸入剛才那一組就能打開', { skip }, async t => {
  const { s, b, tab, g } = await firstTime(t)
  s.net.cut = 'web_pin_set'
  await g.fill(B, '建立')
  await g.until(g.failed, '說連不上')
  await g.fill(C, '建立')
  await g.until(() => g.text().includes(LOCK_TITLE), '換成輸入 PIN')
  assert.ok(g.text().includes(PIN_TEXT.exists))
  await g.fill(B, '解鎖')
  await g.until(() => tab.reloads === 1, '重新整理打開')
  assert.equal(await (await b.open()).use(), true)
})

test('#8492 網頁忘記 PIN 設新的：回應斷掉再按儲存，直接打開，不說登入隔太久', { skip }, async t => {
  const { s, b, tab, g } = await afterForgot(t)
  assert.match(g.text(), /設新的 PIN/)
  s.net.cut = 'web_pin_set'
  await g.fill(B, '儲存')
  await g.until(g.failed, '說連不上')
  await g.fill(B, '儲存')
  await g.until(() => tab.reloads === 1, '重新整理打開')
  const after = await b.open()
  assert.deepEqual([await after.use(), after.login.status().pin, await s.sent()], [true, undefined, 2])
})

test('#8492 網頁忘記 PIN 設新的：斷線後重新整理再設同一組，認得是同一次；網頁照舊鎖著，輸入新的就打開', { skip }, async t => {
  const { s, b, g } = await afterForgot(t)
  s.net.cut = 'web_pin_set'
  await g.fill(B, '儲存')
  await g.until(g.failed, '說連不上')
  const tab = await b.open()
  assert.equal(tab.login.status().pin.kind, 'forgot')
  assert.equal(await tab.login.setPin(B), null)
  assert.equal(await (await b.open()).use(), false)
  const locked = await b.open()
  assert.equal(locked.login.status().pin.kind, 'enter')
  await locked.login.openPin(B)
  assert.deepEqual([await (await b.open()).use(), await s.sent()], [true, 2])
})
