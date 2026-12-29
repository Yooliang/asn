import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createWebLogin, SIGNED_OUT_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { SUSPENDED_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { createCredentialStore, CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'

const BASE = 'https://relay.example.test'
const HOUR = 3600 * 1000
const START = 10 * HOUR
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const tokenOf = claims => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const OLD = tokenOf({ sub: 'u-jia', email: 'jia@example.test', session_id: 'old' })
const NEW = tokenOf({ sub: 'u-jia', email: 'jia@example.test', session_id: 'new' })
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }

function browser({ refuse = { status: 401, error: 'unauthorized' }, viaLink = false } = {}) {
  const local = memory()
  const ended = new Set()
  const tab = () => {
    const session = createWebSession({ storage: local })
    const store = createCredentialStore({ storage: local, now: () => START })
    const hooks = {}
    const held = []
    const reply = used => (ended.has(used) ? { ok: false, status: refuse.status, json: async () => ({ error: refuse.error }) } : { ok: true, status: 200, text: async () => '{"members":[]}' })
    const backend = createBackend({
      base: BASE, session, log: () => {},
      prepare: () => hooks.login?.prepare(),
      onSignedOut: (code, used) => hooks.login?.expireFromBackend(code, used),
      uplink: () => (viaLink ? { request: (_a, parts) => new Promise(done => { held.push(() => done(ended.has(parts.s) ? { status: refuse.status, body: { error: refuse.error } } : { status: 200, body: { members: [] } })) }) } : null),
      fetchFn: (_u, init) => new Promise(done => { held.push(() => done(reply(init.headers['x-asn-user'].slice(7)))) }),
    })
    const login = createWebLogin({ session, store, base: BASE, anon: 'anon', page: { session: memory(), search: () => '', clean: () => {}, reload: () => {} }, backend, now: () => START, log: () => {}, locks: null, timers: { setTimeout: () => 1, clearTimeout: () => {} }, fetchFn: async () => { throw new TypeError('Failed to fetch') } })
    hooks.login = login
    const heard = () => login.storageChanged({ key: CREDENTIAL_KEY, newValue: local.getItem(CREDENTIAL_KEY) })
    const answer = async () => { await settle(); held.splice(0).forEach(go => go()); await settle() }
    return { session, store, backend, login, heard, answer }
  }
  const signIn = (t, access) => t.store.save({ access, refresh: `R-${access.length}`, expiresAt: START + HOUR })
  return { local, ended, tab, signIn }
}

const call = t => t.backend.call('list').then(() => 'ok', e => e.message)

for (const heardFirst of [true, false]) {
  test(`舊登入的回應晚到：另一個分頁剛重新登入同一個帳號，${heardFirst ? '這頁已經換上新的' : '這頁還沒聽到'}，舊的那次被拒不會把新的登入清掉`, async () => {
    const b = browser()
    const a = b.tab()
    b.signIn(a, OLD)
    await a.login.boot()
    const pending = call(a)
    await settle()
    const other = b.tab()
    b.signIn(other, NEW)
    await other.login.boot()
    b.ended.add(OLD)
    if (heardFirst) a.heard()
    await a.answer()
    await pending
    if (!heardFirst) a.heard()
    assert.equal(b.local.getItem(CREDENTIAL_KEY) === null, false, '新的登入還在')
    assert.equal(other.store.load()?.access, NEW)
    assert.deepEqual([a.session.signedIn(), a.session.token(), a.login.status().reason], [true, NEW, ''])
    const next = call(a)
    await a.answer()
    assert.equal(await next, 'ok', '下一個請求用新的登入送出')
  })
}

test('舊登入的回應晚到：被拒的就是現在這一張，照舊登出並說「已登出，請重新登入」', async () => {
  const b = browser()
  const a = b.tab()
  b.signIn(a, OLD)
  await a.login.boot()
  b.ended.add(OLD)
  const pending = call(a)
  await a.answer()
  await pending
  assert.equal(b.local.getItem(CREDENTIAL_KEY), null)
  assert.deepEqual([a.session.signedIn(), a.login.status().reason], [false, SIGNED_OUT_NOTICE])
})

for (const viaLink of [false, true]) test(`舊登入的回應晚到：帳號停用的回覆${viaLink ? '走常駐連線' : ''}也一樣，舊的不清新的；現在這一張被拒才說停用中`, async () => {
  const b = browser({ refuse: { status: 403, error: 'tenant_inactive' }, viaLink })
  const a = b.tab()
  b.signIn(a, OLD)
  await a.login.boot()
  const pending = call(a)
  await settle()
  const other = b.tab()
  b.signIn(other, NEW)
  a.heard()
  b.ended.add(OLD)
  await a.answer()
  await pending
  assert.equal(other.store.load()?.access, NEW)
  assert.equal(a.session.signedIn(), true)
  b.ended.add(NEW)
  const next = call(a)
  await a.answer()
  await next
  assert.deepEqual([a.session.signedIn(), a.login.status().reason, b.local.getItem(CREDENTIAL_KEY)], [false, SUSPENDED_TEXT, null])
})

test('舊登入的回應晚到：網頁啟動把送出時用的登入一起交給登入模組', () => {
  const boot = fs.readFileSync(new URL('../../ui/lib/web/web-boot.mjs', import.meta.url), 'utf8')
  assert.match(boot, /onSignedOut: \(code, used\) => hooks\.login\?\.expireFromBackend\(code, used\)/)
})
