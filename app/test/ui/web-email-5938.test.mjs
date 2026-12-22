import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createWebSession, emailOfToken } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'
import { profileAccountText } from '../../ui/lib/settings/profile-fields.mjs'

globalThis.crypto ??= webcrypto

const b64url = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
const tokenOf = claims => `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url(claims)}.${b64url('signature')}`
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} }
const mutex = () => { let tail = Promise.resolve(); return { request: (_n, fn) => { const r = tail.then(fn); tail = r.then(() => {}, () => {}); return r } } }

function rig(access) {
  const local = memory()
  const logs = []
  const session = createWebSession({ storage: local })
  const store = createCredentialStore({ storage: local, now: () => 1000 })
  store.save({ access, refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  const page = { session: memory(), search: () => '', origin: () => 'https://app.example.test', pathname: () => '/pages/list/list.html', assign: () => {}, clean: () => {} }
  const backend = createBackend({ base: 'https://relay.example.test', session, fetchFn: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }) })
  const login = createWebLogin({ session, store, base: 'https://relay.example.test', anon: 'anon', fetchFn: async () => ({ status: 200, json: async () => ({}) }), page, backend, locks: mutex(), now: () => 1000, timers: noTimers, log: (...a) => logs.push(a.join(' ')) })
  return { login, logs, session }
}

test('#5938 從登入憑證讀出信箱：一般信箱、含非英文字的信箱、沒有信箱欄位都處理', () => {
  assert.equal(emailOfToken(tokenOf({ email: 'owner@example.com', sub: 'u1' })), 'owner@example.com')
  assert.equal(emailOfToken(tokenOf({ email: '王小明@example.com' })), '王小明@example.com')
  assert.equal(emailOfToken(tokenOf({ sub: 'u1' })), '')
  assert.equal(emailOfToken(tokenOf({ email: 42 })), '')
  assert.equal(emailOfToken('AT'), '')
  assert.equal(emailOfToken(''), '')
})

test('#5938 憑證長度不是 4 的倍數、用網址安全字元編碼時也讀得到信箱', () => {
  const email = '>>>>>>>>>>>>@example.com'
  for (const pad of ['', 'x', 'xy', 'xyz']) {
    const token = tokenOf({ email, pad })
    assert.match(token.split('.')[1], /-/)
    assert.equal(token.split('.')[1].includes('='), false)
    assert.equal(emailOfToken(token), email)
  }
})

test('#5938 憑證內容壞掉：丟錯誤，由登入模組寫進紀錄', () => {
  assert.throws(() => emailOfToken(`${b64url({})}.${b64url('not json')}.sig`))
})

test('#5938 網頁版登入後，登入狀態帶信箱；登出後信箱清空', async () => {
  const r = rig(tokenOf({ email: 'owner@example.com' }))
  await r.login.boot()
  assert.deepEqual(r.login.status(), { signed_in: true, email: 'owner@example.com', reason: '', failure: '' })
  await r.login.logout()
  assert.equal(r.login.status().email, '')
})

test('#5938 網頁主機的 auth_status 回信箱，設定個人頁就寫「已登入：信箱」，不再寫「（沒有 email）」', async () => {
  const r = rig(tokenOf({ email: 'owner@example.com' }))
  const host = createWebHost({ auth: r.login, version: '1', storage: memory() })
  const st = await host.invoke('auth_status')
  assert.equal(st.signed_in, true)
  assert.equal(st.email, 'owner@example.com')
  assert.equal(profileAccountText({ signed_in: st.signed_in, email: st.email }), '已登入：owner@example.com')
})

test('#5938 憑證裡沒有信箱：主機回 null，畫面照舊寫「（沒有 email）」，不亂猜', async () => {
  const r = rig(tokenOf({ sub: 'u1' }))
  const host = createWebHost({ auth: r.login, version: '1', storage: memory() })
  const st = await host.invoke('auth_status')
  assert.equal(st.signed_in, true)
  assert.equal(st.email, null)
  assert.equal(profileAccountText({ signed_in: st.signed_in, email: st.email }), '已登入：（沒有 email）')
})

test('#5938 憑證壞掉讀不出信箱：登入狀態不受影響，原因寫進紀錄', async () => {
  const r = rig(`${b64url({})}.${b64url('not json')}.sig`)
  await r.login.boot()
  const st = r.login.status()
  assert.equal(st.signed_in, true)
  assert.equal(st.email, '')
  assert.equal(r.logs.some(x => x.includes('登入憑證裡讀不到帳號信箱')), true)
})
