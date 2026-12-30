import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'

const HOUR = 3600 * 1000
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: 'u-1', email: 'a@example.test', session_id: 's1' })).toString('base64url')}.s`

const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})

const asked = []
const local = memory()
const fakes = {
  localStorage: local,
  sessionStorage: memory(),
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() {} },
  history: { state: null, replaceState() {} },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  addEventListener: () => {},
  removeEventListener: () => {},
  BroadcastChannel: undefined,
  fetch: async (url, init) => {
    const action = JSON.parse(typeof init?.body === 'string' ? init.body : '{}').action ?? String(url)
    asked.push(action)
    if (!/whoami|web_key_publish|term_view_start/.test(action)) throw new TypeError('Failed to fetch')
    const start = action.includes('term_view_start')
    const reply = action.includes('whoami') ? { node: 'web-1', bell_topic: 'x' } : start ? { error: 'no_key' } : { ok: true }
    return new Response(JSON.stringify(reply), { status: start ? 409 : 200, headers: { 'content-type': 'application/json' } })
  },
}
for (const name of ['setInterval', 'setTimeout']) {
  const real = globalThis[name]
  globalThis[name] = (fn, ms, ...a) => { const t = real(fn, ms, ...a); return ms >= 1000 ? t.unref() : t }
}
for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })

test('#4406 網頁啟動時真的接上看畫面：能看，按下去先交公鑰再發起', async () => {
  local.setItem(CREDENTIAL_KEY, JSON.stringify({ access: TOKEN, refresh: 'RT', expiresAt: Date.now() + HOUR, loginAt: Date.now(), lastUsedAt: Date.now() }))
  await import('../../ui/lib/web/web-boot.mjs')
  const { webSession } = await import('../../ui/lib/web/web-session.mjs')
  after(() => webSession.clearToken())
  const { invoke, remoteViewApi } = await import('../../ui/lib/core/tauri.mjs')
  await invoke('startup_info', {})
  assert.equal(await remoteViewApi.available('pc-1'), true)
  await assert.rejects(remoteViewApi.start('pc-1', '小乙', '工作機'), /還沒準備好讓別台看/)
  const mine = asked.map(a => /whoami|web_key_publish|term_view_start/.exec(a)?.[0]).filter(Boolean)
  assert.deepEqual(mine.slice(-2), ['web_key_publish', 'term_view_start'], asked.join('、'))
})
