import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createWebLogin, SHARED_NOTICE_KEY, SIGNED_OUT_NOTICE, WEB_FULL_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { WEB_FULL_CODE } from '../../ui/lib/web/web-backend.mjs'
import { SUSPENDED_TEXT, TENANT_INACTIVE_CODE } from '../../ui/lib/notice/plain-errors.mjs'
import { CREDENTIAL_KEY, createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

globalThis.crypto ??= webcrypto

const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), has: k => m.has(k) } }
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} }

function tabs() {
  const local = memory()
  const make = () => {
    const session = createWebSession({ storage: local })
    const store = createCredentialStore({ storage: local, now: () => 1000 })
    const page = { session: memory(), search: () => '', origin: () => 'https://app.example.test', pathname: () => '/', assign: () => {}, clean: () => {}, reload: () => {} }
    const login = createWebLogin({ session, store, base: 'https://relay.example.test', anon: 'anon', fetchFn: async () => ({ status: 200, json: async () => ({}) }), page, local, locks: null, now: () => 1000, timers: noTimers, log: () => {} })
    return { login, session, store, page }
  }
  const a = make()
  const b = make()
  a.store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 + 3600 * 1000 })
  return { local, a, b }
}

async function bothSignedIn() {
  const r = tabs()
  await r.a.login.boot()
  await r.b.login.boot()
  assert.equal(r.a.session.signedIn(), true)
  assert.equal(r.b.session.signedIn(), true)
  return r
}

test('#8640 一個分頁因帳號停用被登出，其他分頁也顯示停用那一句', async () => {
  const r = await bothSignedIn()
  const oldValue = r.local.getItem(CREDENTIAL_KEY)
  r.a.login.expireFromBackend(TENANT_INACTIVE_CODE)
  assert.equal(r.a.login.status().reason, SUSPENDED_TEXT)
  r.b.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.equal(r.b.session.signedIn(), false)
  assert.equal(r.b.login.status().reason, SUSPENDED_TEXT)
  assert.equal(r.b.page.session.getItem('asnWebLoginNotice'), SUSPENDED_TEXT)
})

test('#8640 一個分頁因登入的瀏覽器太多被登出，其他分頁也顯示同一句', async () => {
  const r = await bothSignedIn()
  const oldValue = r.local.getItem(CREDENTIAL_KEY)
  r.a.login.expireFromBackend(WEB_FULL_CODE)
  assert.equal(r.a.login.status().reason, WEB_FULL_NOTICE)
  r.b.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.equal(r.b.login.status().reason, WEB_FULL_NOTICE)
})

test('#8640 一般登出照舊說「已登出，請重新登入」，不留共用原因', async () => {
  const r = await bothSignedIn()
  const oldValue = r.local.getItem(CREDENTIAL_KEY)
  r.a.login.expireFromBackend('unauthorized')
  assert.equal(r.a.login.status().reason, SIGNED_OUT_NOTICE)
  assert.equal(r.local.has(SHARED_NOTICE_KEY), false)
  r.b.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.equal(r.b.login.status().reason, SIGNED_OUT_NOTICE)
})

test('#8640 共用原因的鍵在允許清單裡，存了看不懂的字不照抄上畫面', async () => {
  assert.ok(LOCAL_KEYS.includes(SHARED_NOTICE_KEY))
  const r = await bothSignedIn()
  const oldValue = r.local.getItem(CREDENTIAL_KEY)
  r.local.setItem(SHARED_NOTICE_KEY, '隨便一句話')
  r.local.removeItem(CREDENTIAL_KEY)
  r.b.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.equal(r.b.login.status().reason, SIGNED_OUT_NOTICE)
})
