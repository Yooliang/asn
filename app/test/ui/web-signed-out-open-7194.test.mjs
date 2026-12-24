import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebLogin, SIGNED_OUT_NOTICE } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { mountWebLogin, mountWebLoginIfSignedOut } from '../../ui/pages/list/web-login-mount.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }

test('#7194 打開時登入已經失效：登入頁寫「已登出，請重新登入」；從沒登入過就不寫', async () => {
  for (const [saved, notice] of [[true, SIGNED_OUT_NOTICE], [false, '']]) {
    const local = memory()
    const session = createWebSession({ storage: local })
    const store = createCredentialStore({ storage: local, now: () => 1000 })
    if (saved) store.save({ access: 'OLD', refresh: 'RT', expiresAt: 999 })
    const page = { session: memory(), search: () => '', clean: () => {} }
    const login = createWebLogin({ session, store, base: 'https://relay.example.test', anon: 'anon', fetchFn: async () => ({ status: 400, json: async () => ({ error: 'invalid_grant' }) }), page, locks: null, now: () => 1000, timers: { setTimeout: () => 1, clearTimeout: () => {} }, log: () => {} })
    const host = createWebHost({ auth: login, version: '1', storage: local })
    assert.equal((await host.invoke('startup_info')).needs_login, true)
    assert.equal((await host.invoke('auth_status')).notice, notice)
  }
})

test('#7194 主畫面還沒接上通知，登入就先被清掉：接上時補一次回到登入頁；還登入著就不動；兩邊同時來也只畫一張', async () => {
  const env = mountComponent({ render: () => null })
  env.document.body.innerHTML = '<div id="app"></div>'
  const auth = { status: async () => ({ signed_in: false, notice: SIGNED_OUT_NOTICE, failure: '' }), login: async () => {} }
  const mount = () => mountWebLogin({ vue: env.Vue, auth })
  try {
    await mountWebLoginIfSignedOut({ auth: { status: async () => ({ signed_in: true }) }, mount })
    assertNoEl(env.document, '#web-login')
    await Promise.all([mountWebLoginIfSignedOut({ auth, mount }), mount()])
    assert.equal(env.document.querySelectorAll('#web-login').length, 1)
    assert.ok(env.document.getElementById('web-login').textContent.includes(SIGNED_OUT_NOTICE))
  } finally { env.unmount() }
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8'), /core\.hub\.on\('asn:web-signed-out'[^\n]+\n\s*void mountWebLoginIfSignedOut\(\)/)
})
