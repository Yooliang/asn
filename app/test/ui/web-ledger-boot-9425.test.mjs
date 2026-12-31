import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { randomBytes } from 'node:crypto'
import { fakeIdb } from '../helpers/fake-idb.mjs'
import { ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'
import { CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'

const HOUR = 3600 * 1000
const memory = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: 'u-1', email: 'a@example.test', session_id: 's1' })).toString('base64url')}.s`

const CONFIG = 'test:web-config'
registerHooks({
  resolve: (spec, ctx, next) => (spec.endsWith('/vendor/web-config.mjs') ? { url: CONFIG, shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === CONFIG ? { format: 'module', shortCircuit: true, source: "export const RELAY_URL = 'https://relay.example.test'; export const ANON_KEY = 'anon'; export const WEB_VERSION = '0.4.0'" } : next(url, ctx)),
})

const back = roomBackend(), idb = fakeIdb(), local = memory(), asked = []
back.say('午餐吃什麼')
const KEY = { id: 'k1', key: randomBytes(32).toString('base64url') }
const answers = {
  web_ledger_key: () => KEY,
  web_logout: () => ({ ok: true, count: 1 }),
  room_list: () => back.rooms(),
  room_read: q => back.readRoom({ since: Number(q.get('since')), limit: 50, held_to: Number(q.get('held_to')) || undefined }),
}
const fakes = {
  localStorage: local,
  sessionStorage: memory(),
  indexedDB: idb,
  location: { search: '', hash: '', origin: 'https://app.example.test', pathname: '/', assign() {}, reload() {} },
  history: { state: null, replaceState() {} },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null },
  addEventListener: () => {},
  removeEventListener: () => {},
  BroadcastChannel: undefined,
  fetch: async url => {
    const q = new URL(url).searchParams, action = q.get('action')
    if (!answers[action]) throw new TypeError('Failed to fetch')
    asked.push(action)
    return new Response(JSON.stringify(await answers[action](q)), { status: 200, headers: { 'content-type': 'application/json' } })
  },
}
for (const name of ['setInterval', 'setTimeout']) {
  const real = globalThis[name]
  globalThis[name] = (fn, ms, ...a) => { const t = real(fn, ms, ...a); return ms > 1000 ? t.unref() : t }
}
for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
const kept = () => idb.rows('books')
const until = async cond => { for (let i = 0; i < 400 && !cond(); i++) await new Promise(ok => { setTimeout(ok, 10) }); assert.ok(cond(), '等到了') }

test('#9425 網頁啟動時真的接上：打開對話就跟後台要密碼、存進瀏覽器；從畫面登出就清空', async () => {
  local.setItem(CREDENTIAL_KEY, JSON.stringify({ access: TOKEN, refresh: 'RT', expiresAt: Date.now() + HOUR, loginAt: Date.now(), lastUsedAt: Date.now() }))
  await import('../../ui/lib/web/web-boot.mjs')
  const { transportsFor } = await import('../../ui/shells/transports.mjs')
  const { capsWeb } = await import('../../ui/shells/caps-web.mjs')
  const { invoke } = await import('../../ui/lib/core/tauri.mjs')
  await invoke('startup_info', {})
  const { rooms } = transportsFor(capsWeb)
  await rooms.rooms()
  await rooms.read({ room: ROOM, agent: null, since: 0, limit: 50, mark: false })
  await until(() => kept().length === 1)
  assert.equal(asked.filter(a => a === 'web_ledger_key').length, 1)
  assert.equal([...local.m.values()].join().includes(KEY.key), false)
  await invoke('auth_logout', {})
  await until(() => kept().length === 0)
  assert.ok(asked.includes('web_logout'))
})
