import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createWebLogin, SIGNED_OUT_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { SUSPENDED_CODE, SUSPENDED_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'

globalThis.crypto ??= webcrypto

const BASE = 'https://relay.example.test'
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), has: k => m.has(k) } }
const mutex = () => { let tail = Promise.resolve(); return { request: (_n, fn) => { const r = tail.then(fn); tail = r.then(() => {}, () => {}); return r } } }
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} }
const answer = (status, error) => async () => ({ ok: status < 400, status, text: async () => JSON.stringify(error ? { error } : { members: [] }), json: async () => (error ? { error } : { members: [] }) })

function rig({ reply, line = null }) {
  const local = memory()
  const session = createWebSession({ storage: local })
  const store = createCredentialStore({ storage: local, now: () => 1000 })
  const page = { session: memory(), search: () => '', origin: () => 'https://app.example.test', pathname: () => '/', assign: () => {}, clean: () => {} }
  const hooks = {}
  const backend = createBackend({ base: BASE, session, fetchFn: reply, log: () => {}, prepare: () => hooks.login?.prepare(), onSignedOut: code => hooks.login?.expireFromBackend(code), uplink: () => line })
  const login = createWebLogin({ session, store, base: BASE, anon: 'anon', fetchFn: async () => ({ status: 200, json: async () => ({}) }), page, backend, locks: mutex(), now: () => 1000, timers: noTimers, log: () => {} })
  hooks.login = login
  store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  return { login, session, store, local, backend, host: createWebHost({ auth: login, version: '1', storage: memory(), backend }) }
}

test('帳號停用：網頁請求回帳號停用時，清掉這個瀏覽器的登入，回到登入畫面並說「這個帳號目前停用中」，跟電腦版同一句', async () => {
  const r = rig({ reply: answer(403, 'tenant_inactive') })
  await r.login.boot()
  assert.equal(r.session.signedIn(), true)
  await assert.rejects(() => r.host.invoke('relay_list'), e => e.code === SUSPENDED_CODE && e.message === SUSPENDED_TEXT)
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.store.load(), null)
  assert.equal((await r.host.invoke('auth_status')).notice, SUSPENDED_TEXT)
  assert.equal(SUSPENDED_TEXT, '這個帳號目前停用中')
  await r.login.login('google').catch(() => {})
  assert.equal(r.login.status().reason, '', '再登入一次就清掉說明；帳號恢復後照常登入')
})

test('帳號停用：走常駐連線的請求被拒也一樣回到登入畫面', async () => {
  const sent = []
  const line = { request: async action => { sent.push(action); return { status: 403, body: { error: 'tenant_inactive' } } } }
  const r = rig({ reply: answer(200), line })
  await r.login.boot()
  await assert.rejects(() => r.backend.call('inbox'), e => e.code === SUSPENDED_CODE)
  assert.deepEqual(sent, ['inbox'])
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.login.status().reason, SUSPENDED_TEXT)
})

test('帳號沒停用：其他 403 不登出，401 照舊說「已登出，請重新登入」', async () => {
  const forbidden = rig({ reply: answer(403, 'web_forbidden') })
  await forbidden.login.boot()
  await assert.rejects(() => forbidden.backend.call('list'), e => e.code === 'web:forbidden')
  await assert.rejects(() => forbidden.backend.call('list'), e => e.code !== SUSPENDED_CODE)
  assert.equal(forbidden.session.signedIn(), true)
  const other = rig({ reply: answer(403, 'forbidden') })
  await other.login.boot()
  await assert.rejects(() => other.backend.call('list'), e => e.code !== SUSPENDED_CODE)
  assert.equal(other.session.signedIn(), true)
  const out = rig({ reply: answer(401, 'unauthorized') })
  await out.login.boot()
  await assert.rejects(() => out.backend.call('list'), e => e.code === 'auth:signed_out')
  assert.equal(out.login.status().reason, SIGNED_OUT_NOTICE)
  const ok = rig({ reply: answer(200) })
  await ok.login.boot()
  assert.deepEqual(await ok.backend.call('list'), { members: [] })
  assert.equal(ok.session.signedIn(), true)
})
