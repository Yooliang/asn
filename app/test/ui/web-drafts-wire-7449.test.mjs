import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { DRAFTS_KEY } from '../../ui/lib/web/web-drafts.mjs'
import { mountComponent } from '../helpers/render.mjs'

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const JIA = `h.${Buffer.from(JSON.stringify({ sub: 'u-jia', email: 'jia@example.test' })).toString('base64url')}.s`
const HOUR = 3600 * 1000

const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})

const local = memory()
const tab = memory()
const fakes = {
  localStorage: local,
  sessionStorage: tab,
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() {} },
  history: { state: null, replaceState() {} },
  fetch: async () => { throw new TypeError('Failed to fetch') },
  BroadcastChannel: undefined,
}

test('#7449 網頁啟動時真的接上：打的字存進分頁，按登出就清掉', async () => {
  const { usePerChatDraft } = await import('../../ui/lib/chat/draft-store.mjs')
  for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
  globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null }
  globalThis.addEventListener ??= () => {}
  globalThis.removeEventListener ??= () => {}
  local.setItem(CREDENTIAL_KEY, JSON.stringify({ access: JIA, refresh: 'RT', expiresAt: Date.now() + HOUR, loginAt: Date.now(), lastUsedAt: Date.now() }))
  await import('../../ui/lib/web/web-boot.mjs')
  const { webSession } = await import('../../ui/lib/web/web-session.mjs')
  const { invoke } = await import('../../ui/lib/core/tauri.mjs')
  after(() => invoke('auth_logout', {}))
  await invoke('startup_info', {})
  assert.equal(webSession.signedIn(), true)

  let box
  const m = mountComponent({ setup() { box = usePerChatDraft(() => ({ partnerId: 'p_1' })); return () => null } }, () => ({}))
  try {
    box.draft.value = '打到一半'
    assert.deepEqual(JSON.parse(tab.getItem(DRAFTS_KEY)), { owner: 'jia@example.test', texts: { p_1: '打到一半' } })
    await invoke('auth_logout', {})
    assert.equal(webSession.signedIn(), false)
    assert.equal(tab.getItem(DRAFTS_KEY), null)
  } finally { m.unmount() }
})
