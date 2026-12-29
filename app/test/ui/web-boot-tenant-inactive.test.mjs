import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'

const HOUR = 3600 * 1000
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const JIA = `h.${Buffer.from(JSON.stringify({ sub: 'u-jia', email: 'jia@example.test' })).toString('base64url')}.s`

const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})

const local = memory()
const fakes = {
  localStorage: local,
  sessionStorage: memory(),
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() {} },
  history: { state: null, replaceState() {} },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  addEventListener: () => {},
  removeEventListener: () => {},
  fetch: async url => (String(url).startsWith('https://relay.example.test?')
    ? { ok: false, status: 403, json: async () => ({ error: 'tenant_inactive' }), text: async () => '{"error":"tenant_inactive"}' }
    : { ok: false, status: 503, json: async () => ({}), text: async () => '' }),
}
for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })

test('網頁啟動時真的接上：後台說帳號停用，就登出並在登入畫面說「這個帳號目前停用中」', async () => {
  local.setItem(CREDENTIAL_KEY, JSON.stringify({ access: JIA, refresh: 'RT', expiresAt: Date.now() + HOUR, loginAt: Date.now(), lastUsedAt: Date.now() }))
  await import('../../ui/lib/web/web-boot.mjs')
  const { webSession } = await import('../../ui/lib/web/web-session.mjs')
  const { SIGNED_OUT_TEXT } = await import('../../ui/lib/web/web-backend.mjs')
  const { SUSPENDED_TEXT } = await import('../../ui/lib/notice/plain-errors.mjs')
  after(() => webSession.clearToken())
  const { invoke } = await import('../../ui/lib/core/tauri.mjs')
  assert.equal((await invoke('startup_info', {})).needs_login, false, '前提：開頁時登入著')
  await assert.rejects(() => invoke('relay_list', {}), e => e.message === SUSPENDED_TEXT || e.message === SIGNED_OUT_TEXT)
  assert.equal(webSession.signedIn(), false)
  assert.equal((await invoke('auth_status', {})).notice, SUSPENDED_TEXT)
})
