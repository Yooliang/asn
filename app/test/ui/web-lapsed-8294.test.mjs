import test from 'node:test'
import assert from 'node:assert/strict'
import { createCredentialStore, CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebLogin, LAPSED_NOTICE, SIGNED_OUT_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

const DAY = 24 * 60 * 60 * 1000
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }

function browser() {
  let t = 1000, renewLater = null
  const local = memory()
  const tab = ({ sess = memory() } = {}) => {
    const session = createWebSession({ storage: local }), store = createCredentialStore({ storage: local, now: () => t })
    const page = { session: sess, search: () => '', clean: () => {}, reload: () => {} }
    const login = createWebLogin({ session, store, base: 'https://relay.example.test', anon: 'anon', fetchFn: async () => { throw new TypeError('Failed to fetch') }, page, locks: null, now: () => t, timers: { setTimeout: fn => { renewLater = fn; return 1 }, clearTimeout: () => {} }, log: () => {} })
    return { session, store, login, notice: async () => (await createWebHost({ auth: login, version: '1', storage: local }).invoke('auth_status')).notice }
  }
  const save = () => tab().store.save({ access: 'A', refresh: 'RT', expiresAt: t + 100 * DAY })
  return { local, tab, save, wait: ms => { t += ms }, renewNow: async () => { renewLater(); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) } }
}

test('#8294 太久沒打開或登入滿 14 天才打開：登入頁說清楚原因，重新整理還在；再登入就不提了', async () => {
  for (const [days, notice] of [[8, LAPSED_NOTICE.idle_max], [15, LAPSED_NOTICE.login_max]]) {
    const b = browser(), sess = memory()
    b.save(); b.wait(days * DAY)
    const w = b.tab({ sess })
    await w.login.boot()
    assert.equal(w.session.signedIn(), false); assert.equal(await w.notice(), notice)
    const again = b.tab({ sess })
    await again.login.boot(); assert.equal(await again.notice(), notice)
    b.save()
    const back = b.tab(); await back.login.boot()
    assert.equal(back.session.signedIn(), true); assert.equal(await back.notice(), '')
    back.store.clear(); await back.login.prepare('whoami'); assert.equal(await back.notice(), SIGNED_OUT_NOTICE)
  }
  const first = browser().tab(); await first.login.boot(); assert.equal(await first.notice(), '')
})

test('#8294 開著的時候登入滿 14 天：這個分頁和另一個分頁都說滿 14 天，不說已登出；別的分頁按登出照舊說已登出', async () => {
  const b = browser()
  b.save()
  const one = b.tab(), two = b.tab()
  await one.login.boot(); await two.login.boot()
  for (let d = 1; d < 14; d++) { b.wait(DAY); await one.login.prepare('whoami'); assert.equal(one.session.signedIn(), true) }
  const oldValue = b.local.getItem(CREDENTIAL_KEY)
  b.wait(DAY); await one.login.prepare('whoami')
  assert.equal(b.local.getItem(CREDENTIAL_KEY), null)
  two.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue })
  assert.deepEqual([await one.notice(), await two.notice()], [LAPSED_NOTICE.login_max, LAPSED_NOTICE.login_max])

  const c = browser()
  c.save()
  const other = c.tab(); await other.login.boot()
  other.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null, oldValue: c.local.getItem(CREDENTIAL_KEY) })
  assert.equal(await other.notice(), SIGNED_OUT_NOTICE)
})

test('#8294 開著沒人動，自動續期時才發現滿 14 天：也說滿 14 天；重新登入以後再按登出，不會留著上次的原因', async () => {
  const b = browser()
  b.save()
  const w = b.tab(); await w.login.boot()
  b.wait(14 * DAY); await b.renewNow()
  assert.equal(w.session.signedIn(), false); assert.equal(await w.notice(), LAPSED_NOTICE.login_max)
  w.store.save({ access: 'A', refresh: 'RT', expiresAt: 1000 * DAY })
  assert.equal(w.store.lapsed(), '')
})
