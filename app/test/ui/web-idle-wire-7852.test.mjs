import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { WEB_USED_KEY } from '../../ui/lib/web/web-idle-watch.mjs'

const HOUR = 3_600_000
const box = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const settle = async () => { for (let i = 0; i < 50; i += 1) await new Promise(r => setImmediate(r)) }
const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})
const heard = {}, asked = []
let reloads = 0
const listen = (e, fn) => { (heard[e] ??= []).push(fn) }
const fakes = {
  localStorage: box(), sessionStorage: box(),
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() { reloads += 1 } },
  history: { state: null, replaceState() {} },
  document: { body: { inert: false, style: { display: '', setProperty(k, v) { this[k] = v } } }, visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  addEventListener: listen, removeEventListener() {},
  fetch: async url => { const a = new URL(url).searchParams.get('action'); asked.push(a); return new Response(JSON.stringify(a === 'account_settings' ? { web_idle_minutes: 60 } : {})) },
}
for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
const signIn = () => localStorage.setItem(CREDENTIAL_KEY, JSON.stringify({ access: 'h.e30.s', refresh: 'R', expiresAt: Date.now() + 9 * HOUR, loginAt: Date.now(), lastUsedAt: Date.now() }))
const used = () => JSON.parse(localStorage.getItem(WEB_USED_KEY))

test('#7852 網頁啟動時真的接上：讀你選的時間；時間到，問後台之前先鎖住並整頁重開；鎖住後再開也不放行', async () => {
  signIn()
  await import('../../ui/lib/web/web-boot.mjs')
  const { webSession } = await import('../../ui/lib/web/web-session.mjs')
  const { invoke } = await import('../../ui/lib/core/tauri.mjs')
  after(() => invoke('auth_logout', {}))
  assert.equal((await invoke('startup_info', {})).needs_login, false)
  await settle()
  assert.equal(used().minutes, 60)
  localStorage.setItem(WEB_USED_KEY, JSON.stringify({ at: Date.now() - HOUR, minutes: 60 }))
  asked.length = 0
  await assert.rejects(() => invoke('relay_list', {}))
  assert.equal(webSession.signedIn(), false)
  assert.equal(localStorage.getItem(CREDENTIAL_KEY), null)
  assert.equal(reloads, 1)
  assert.deepEqual([document.body.inert, document.body.style.display], [true, 'none'])
  assert.equal(asked.includes('list'), false)
  assert.ok(asked.includes('web_logout'), '鎖的時候要告訴後台')
  signIn()
  await import('../../ui/lib/web/web-boot.mjs?again')
  assert.equal((await invoke('startup_info', {})).needs_login, true)
})
