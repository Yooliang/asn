import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { withoutHeldTalk } from '../../../supabase/functions/_shared/held_rows.ts'
import { fakeIdb } from './fake-idb.mjs'
import { ROOM, roomBackend } from './ledger-room-rig.mjs'
import { createCredentialStore } from '../../ui/lib/account/browser-credential.mjs'
import { createIdleWatch } from '../../ui/lib/web/web-idle-watch.mjs'
import { createWebLedger, forgetOnLeave } from '../../ui/lib/web/web-ledger.mjs'
import { createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebVault, VAULT_STORE } from '../../ui/lib/web/web-vault.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { U } from '../fake-relay.mjs'

export const DM = 'dm-0123456789abcdef0123', PID = 'p_0123456789abcdef0123'
const at = n => new Date(Date.parse('2026-12-29T01:00:00Z') + n * 1000).toISOString()
const talk = n => ({ id: U(n), dir: n % 2 ? 'me' : 'them', body: `私下第 ${n} 則`, created_at: at(n), from_node: 'W', attachments: [], room: DM, seq: n })
export const NOW = Date.parse('2026-12-31T00:00:00Z')
export const ask = (over = {}) => ({ room: ROOM, agent: null, since: 0, limit: 50, mark: true, ...over })
export const bodies = r => r.messages.map(m => m.body)
export const rest = (ms = 5) => new Promise(ok => { setTimeout(ok, ms) })
export const kept = idb => idb.rows(VAULT_STORE)
export const until = async cond => { for (let i = 0; i < 400 && !cond(); i++) await rest(); assert.ok(cond(), '等到了') }
export const newKey = () => ({ id: randomUUID(), key: randomBytes(32).toString('base64url') })
const token = (sub, more = {}) => `h.${Buffer.from(JSON.stringify({ sub, ...more })).toString('base64url')}.s`
const local = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

export function backend() {
  const b = roomBackend(), talks = [talk(1), talk(2), talk(3)], held = []
  b.say('午餐吃什麼'); b.mine('便當'); b.photo('看這張')
  return { b, talks, held, history: async (...a) => { held.push(a[5]); return { messages: withoutHeldTalk(structuredClone(talks), a[5]) } } }
}

export function page(t, back, { idb, askKey, now = () => NOW, vaultOver = {} }) {
  const lines = [], asked = []
  const vault = createWebVault({ ask: async () => { asked.push(1); return await askKey() }, idb, saveWaitMs: 0, log: (...a) => lines.push(a.join(' ')), ...vaultOver })
  const web = DEFAULT_IMPLS.web
  const api = transportsFor(capsWeb, { ...DEFAULT_IMPLS, web: { ...web, ledger: () => createWebLedger({ shelf: () => vault, now }), relay: { ...web.relay, history: back.history }, rooms: { ...web.rooms, rooms: () => back.b.rooms(), read: a => back.b.readRoom(a) } } })
  return { api, vault, lines, asked, talk: () => api.relay.history('W', 'W-政策', PID) }
}

export async function readAll(p) {
  await p.api.rooms.rooms()
  return [bodies(await p.api.rooms.read(ask())), bodies(await p.talk())]
}

function browser(t, { pin = false } = {}) {
  const back = backend(), idb = fakeIdb(), store = local(), tabStore = local(), keys = new Map(), reloads = []
  let clock = NOW
  const server = { ended: new Set(), pin, locked: false }
  const sid = tok => JSON.parse(Buffer.from(tok.split('.')[1], 'base64url')).session_id
  function open({ search = '', fetchFn = async () => { throw new Error('offline') } } = {}) {
    const session = createWebSession({ storage: store })
    const credentials = createCredentialStore({ storage: store, now: () => clock })
    const calls = {
      web_ledger_key: tok => { if (server.locked) throw new Error('web_pin'); if (!keys.has(sid(tok))) keys.set(sid(tok), newKey()); return keys.get(sid(tok)) },
      web_lock: () => { if (server.pin) { server.locked = true; return { pin: 'enter' } } return {} },
    }
    const call = async (action, { token: tok = session.token() } = {}) => { if (server.ended.has(sid(tok))) throw Object.assign(new Error('401'), { code: 'auth:signed_out' }); return calls[action](tok) }
    const p = page(t, back, { idb, askKey: () => call('web_ledger_key') })
    const timers = { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0 }
    const idle = createIdleWatch({ session, storage: store, win: { addEventListener() {} }, now: () => clock, timers, log() {} })
    const login = createWebLogin({
      session, store: credentials, base: 'https://b.test', anon: 'a', now: () => clock, local: store, idle, timers, log() {}, locks: null,
      fetchFn,
      page: { session: tabStore, search: () => search, reload: () => reloads.push(1), clean() {}, cover() {} },
      backend: { call, ping: async (_a, o) => { server.ended.add(sid(o.token)); keys.delete(sid(o.token)) } },
      onEnd: () => { void p.vault.wipe() },
    })
    forgetOnLeave(session, p.api.forgetLedger)
    return { ...p, login, session }
  }
  const accessOf = (sub, id) => token(sub, { session_id: id })
  const signIn = (sub, id) => createCredentialStore({ storage: store, now: () => clock }).save({ access: accessOf(sub, id), refresh: 'r', expiresAt: clock + 3600_000 })
  return { back, idb, store, tabStore, keys, server, reloads, open, signIn, accessOf, pass: ms => { clock += ms } }
}

export async function used(t, over) {
  const w = browser(t, over)
  w.signIn('u1', 'login-1')
  const tab = w.open()
  await tab.login.boot()
  await readAll(tab)
  await until(() => kept(w.idb).length === 3)
  return { w, tab }
}
