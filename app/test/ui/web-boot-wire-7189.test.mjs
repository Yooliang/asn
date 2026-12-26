import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'

const HOUR = 3600 * 1000
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const JIA = `h.${Buffer.from(JSON.stringify({ sub: 'u-jia', email: 'jia@example.test' })).toString('base64url')}.s`
const settle = async () => { for (let i = 0; i < 50; i += 1) await new Promise(r => setImmediate(r)) }

const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})

const listeners = {}
const asked = []
const local = memory()
const fakes = {
  localStorage: local,
  sessionStorage: memory(),
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() {} },
  history: { state: null, replaceState() {} },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  addEventListener: (e, fn) => { (listeners[e] ??= []).push(fn) },
  removeEventListener: () => {},
  BroadcastChannel: undefined,
  fetch: async url => { asked.push(String(url)); throw new TypeError('Failed to fetch') },
}
for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
const fire = (e, ev = {}) => { for (const fn of listeners[e] ?? []) fn(ev) }
const renewals = () => asked.filter(u => u.includes('/auth/v1/token')).length

test('#7189 網頁啟動時真的接上：網路回來馬上再換憑證，別的分頁登出這邊跟著登出', async () => {
  local.setItem(CREDENTIAL_KEY, JSON.stringify({ access: JIA, refresh: 'RT', expiresAt: Date.now() - HOUR, loginAt: Date.now() - 2 * HOUR, lastUsedAt: Date.now() }))
  await import('../../ui/lib/web/web-boot.mjs')
  const { webSession } = await import('../../ui/lib/web/web-session.mjs')
  after(() => webSession.clearToken())
  const { invoke } = await import('../../ui/lib/core/tauri.mjs')
  await invoke('startup_info', {})
  await settle()
  assert.equal(webSession.signedIn(), true, '前提：連不上時登入留著')
  const before = renewals()
  await assert.rejects(() => invoke('relay_list', {}))
  assert.equal(renewals(), before, '前提：剛失敗過，五秒內不再試')
  fire('online')
  await assert.rejects(() => invoke('relay_list', {}))
  assert.ok(renewals() > before, '網路回來那一刻要接到換憑證')
  local.removeItem(CREDENTIAL_KEY)
  fire('storage', { key: CREDENTIAL_KEY, newValue: null })
  assert.equal(webSession.signedIn(), false)
})
