import worker from '../../../cloudflare/relay-proxy/worker.js'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../../../supabase/functions/_shared/link_internal.ts'
import { handleLinkToken, LINK_SECRET_ENV, LINK_WEB_ENV, webLinkCaps } from '../../../supabase/functions/_shared/link_token.ts'
import { handleWhoami } from '../../../supabase/functions/_shared/whoami.ts'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebServices } from '../../ui/lib/web/web-services.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

export const BASE = 'https://relay.example.test'
export const SECRET = 'link-test-secret-' + 'k'.repeat(32)
export const ME = { id: 'web_7f3a21', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8', bell_topic: 'relay-bell-web' }
export const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
let busy = 0
export const during = async fn => { busy += 1; try { return await fn() } finally { busy -= 1 } }
const turn = () => new Promise(res => setImmediate(res))
export const settle = async (turns = 12) => { for (let i = 0; i < turns; i = busy > 0 ? 0 : i + 1) await turn() }
export const spin = async (turns = 30) => { for (let i = 0; i < turns; i += 1) await turn() }
export const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await turn(); return cond() }

export function fakeLocks() {
  const held = new Map()
  const lines = new Map()
  const next = name => {
    if (held.has(name)) return
    const row = (lines.get(name) ?? []).shift()
    if (!row) return
    held.set(name, row)
    Promise.resolve().then(row.hold).then(row.resolve, row.reject).finally(() => { if (held.get(name) === row) { held.delete(name); next(name) } })
  }
  const request = owner => (name, { signal } = {}, hold) => new Promise((resolve, reject) => {
    const row = { hold, resolve, reject, owner }
    if (!lines.has(name)) lines.set(name, [])
    lines.get(name).push(row)
    signal?.addEventListener('abort', () => { const line = lines.get(name); const i = line.indexOf(row); if (i >= 0) { line.splice(i, 1); reject(signal.reason) } })
    next(name)
  })
  return {
    held,
    of: owner => ({ request: request(owner) }),
    kill(owner) {
      for (const line of lines.values()) for (const row of line.filter(r => r.owner === owner)) line.splice(line.indexOf(row), 1)
      for (const [name, row] of [...held]) if (row.owner === owner) { held.delete(name); next(name) }
    },
  }
}

export function fakeTime() {
  let at = 0
  let set = 0
  let id = 0
  const rows = new Map()
  return {
    now: () => at + set,
    setBack: ms => { set -= ms },
    set: (fn, ms) => { id += 1; rows.set(id, { fn, due: at + ms }); return id },
    clear: n => { rows.delete(n) },
    jump: ms => { at += ms },
    async pass(ms) {
      const end = at + ms
      for (;;) {
        const due = [...rows].filter(([, r]) => r.due <= end).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0]
        if (!due) break
        rows.delete(due[0])
        at = Math.max(at, due[1].due)
        due[1].fn()
        await settle(4)
      }
      at = end
      await settle(4)
    },
  }
}

export const INTERNAL_ENV = { [LINK_INTERNAL_SECRET_ENV]: 'inner-test-secret-'.padEnd(40, 'i'), [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal' }

export function linkWorld({ env = { [LINK_SECRET_ENV]: SECRET, [LINK_WEB_ENV]: '1', ...INTERNAL_ENV }, locks = fakeLocks(), inbox = () => [], issue = null, api = null, channel } = {}) {
  const world = { env, locks, sockets: [], bells: [], calls: [], logs: [], issued: [], tenants: [], tabs: [], uplink: null, tokenShift: 0, pong: true, account: true, spread: 0 }
  const envOf = k => world.env[k]
  const accountFlag = async () => ({ data: world.account, error: null })
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const answer = async (url, init, calls = world.calls) => {
    const action = new URL(url).searchParams.get('action')
    calls.push(action)
    if (action === 'whoami') return reply(200, { ...await handleWhoami({ rpc: async () => ({ data: '0.4.1', error: null }) }, ME), ...await webLinkCaps({ env: envOf, rpc: accountFlag }, ME.id, true) })
    if (action === 'link_token') {
      const res = issue ? await issue() : await handleLinkToken({ env: envOf, now: () => Date.now() + world.tokenShift, limiter: { take: () => true }, rpc: accountFlag }, ME, true)
      if (res.ok) world.issued.push((await res.clone().json()).token)
      return res
    }
    if (api) { const got = await api(action, { ...Object.fromEntries(new URL(url).searchParams), ...JSON.parse(init?.body ?? '{}') }, init); if (got) return reply(got.status, got.body) }
    if (action === 'inbox') return reply(200, { messages: inbox() })
    if (action === 'room_list') return reply(200, { rooms: [] })
    if (action === 'room_read') return reply(200, { messages: [], last_seq: 0 })
    if (action === 'list') return reply(200, { members: [] })
    if (action === 'send') return reply(200, { id: 'sent-1' })
    if (action === 'room_post') return reply(200, { seq: 1 })
    if (action === 'resume') return reply(200, { v: 1, mail: inbox(), rooms: [], cursor: { v: 1, mail: null, rooms: {} }, has_more: false })
    return reply(200, {})
  }
  world.answer = answer
  const fetchFn = (url, init) => during(() => answer(url, init))
  const relayEnv = {
    ASN_LINK_ENABLED: '1',
    ASN_LINK_TOKEN_SECRET: SECRET,
    ASN_LINK: { idFromName: n => n, get: id => ({ fetch: async () => { world.tenants.push(id); return new Response(null, { status: 204 }) } }) },
  }
  world.open = () => world.sockets.filter(s => !s.closed)
  world.tab = ({ visible = true } = {}) => {
    const time = fakeTime()
    const watchers = new Set()
    const waits = new Set()
    const tab = { time, visible, rings: [], notice: '', storage: memory() }
    const session = createWebSession({ storage: memory() })
    const log = (...a) => world.logs.push(a.join(' '))
    tab.backend = createBackend({ base: BASE, session, fetchFn, log, onSignedOut: () => session.clearToken(), uplink: () => tab.services?.link.uplink() ?? null })
    tab.host = createWebHost({ storage: memory(), backend: tab.backend, base: BASE, fetchFn })
    void tab.host.listen('relay-bell', p => tab.rings.push(p))
    tab.online = () => { for (const fn of [...waits]) fn() }
    tab.show = on => { tab.visible = on; for (const fn of [...watchers]) fn() }
    const socketOf = list => (url, protocols) => {
      const s = {
        url, protocols, sent: [], closed: false, tab,
        send(text) { const frame = JSON.parse(text); this.sent.push(frame); if (frame.t === 'ping' && world.pong) this.push({ v: 1, t: 'pong' }); if (frame.t === 'req') world.uplink?.(text, this) },
        close() { this.closed = true },
        async accept() {
          const res = await worker.fetch(new Request(url.replace('wss:', 'https:'), { headers: { upgrade: 'websocket', 'sec-websocket-protocol': protocols.join(', ') } }), relayEnv)
          if (res.status !== 204) { this.drop(1006); return res.status }
          this.onopen?.()
          return res.status
        },
        push(frame) { this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) }) },
        drop(code) { this.closed = true; this.onclose?.({ code }) },
      }
      list.push(s)
      return s
    }
    tab.services = createWebServices({
      backend: tab.backend, session, base: BASE, anon: 'anon', version: '0.4.1', emit: tab.host.emit,
      screen: { visible: () => tab.visible, onVisibility: fn => { watchers.add(fn); return () => watchers.delete(fn) } },
      win: { addEventListener: (kind, fn) => { if (kind === 'online') waits.add(fn) }, removeEventListener: () => {} },
      notice: { show: (ctx, key) => { tab.notice = key; tab.press = ctx.onAction }, hide: () => { tab.notice = '' } },
      bellDeps: { makeSocket: socketOf(world.bells), setTimer: fn => { tab.bellRetry = fn; return 1 }, clearTimer: () => {}, setBeat: () => 1, clearBeat: () => {}, log },
      linkDeps: { ...(channel === undefined ? {} : { makeChannel: channel }), locks: locks && locks.of(tab), makeSocket: socketOf(world.sockets), storage: tab.storage, setTimer: time.set, clearTimer: time.clear, now: time.now, random: () => world.spread, log },
    })
    tab.signIn = () => session.setToken('header.payload.web-login')
    tab.signOut = () => session.clearToken()
    tab.crash = () => {
      for (const s of [...world.sockets, ...world.bells]) if (s.tab === tab) Object.assign(s, { closed: true, onopen: null, onmessage: null, onclose: null })
      locks.kill(tab)
    }
    tab.signIn()
    world.tabs.push(tab)
    return tab
  }
  world.end = () => { for (const t of world.tabs) t.signOut() }
  return world
}
