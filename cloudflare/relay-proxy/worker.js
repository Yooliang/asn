const LINK_PROTOCOL = 'asn-link.v1'
const LINK_SECRET_ENV = 'ASN_LINK_TOKEN_SECRET'
const LINK_SECRET_PREVIOUS_ENV = 'ASN_LINK_TOKEN_SECRET_PREVIOUS'
const LINK_SCOPE = 'link'
const LINK_TOKEN_MAX_TTL = 120
const LINK_TOKEN_MAX_LENGTH = 2048
const LINK_CONN_SECONDS = 1800
const LINK_IAT_SKEW = 60
const LINK_ID = /^[A-Za-z0-9_-]{1,64}$/
const LINK_KEY_TAG = /^[0-9a-f]{32}$/
const LINK_H_TENANT = 'x-asn-link-tenant'
const LINK_H_NODE = 'x-asn-link-node'
const LINK_H_IAT = 'x-asn-link-iat'
const LINK_H_EXP = 'x-asn-link-exp'
const LINK_H_UNTIL = 'x-asn-link-until'
const LINK_H_JTI = 'x-asn-link-jti'
const LINK_H_KEY = 'x-asn-link-key'
const LINK_PING = '{"v":1,"t":"ping"}'
const LINK_PONG = '{"v":1,"t":"pong"}'
const LINK_REPLACED = '{"v":1,"t":"replaced"}'
const LINK_CLOSE_REPLACED = 4409
const LINK_INTERNAL_PATH = '/link/internal'
const LINK_INTERNAL_SECRET_ENV = 'ASN_LINK_INTERNAL_SECRET'
const LINK_INTERNAL_SCOPE = 'link-internal'
const LINK_INTERNAL_MAX_TTL = 60
const LINK_INTERNAL_MAX_BYTES = 256 * 1024
const LINK_INTERNAL_MAX_NODES = 200
const LINK_REVOKE_GRACE = 5
const LINK_REVOKE_KEEP = LINK_TOKEN_MAX_TTL + LINK_IAT_SKEW + LINK_REVOKE_GRACE
const LINK_REVOKED_KEY = 'revoked'
const LINK_ALL_NODES = '*'
const LINK_USED_KEY = 'used'
const LINK_USED_KEEP = LINK_IAT_SKEW
const LINK_USED_MAX = 1000
const LINK_UPLINK_SECRET_ENV = 'ASN_LINK_UPLINK_SECRET'
const LINK_UPLINK_SCOPE = 'link-uplink'
const LINK_UPLINK_HEADER = 'x-asn-link-uplink'
const LINK_UPLINK_TTL = 30
const LINK_UPLINK_ACTION = /^[a-z][a-z0-9_]{0,63}$/
const LINK_UPLINK_FRAME_MAX = 1024 * 1024
const LINK_UPLINK_MAX_BYTES = 256 * 1024
const LINK_UPLINK_RES_MAX_BYTES = 1000 * 1024
const LINK_UPLINK_TIMEOUT_MS = 15000
const LINK_UPLINK_PER_CONN = 16
const LINK_UPLINK_PER_OBJECT = 64
const LINK_UPLINK_PER_MINUTE = 240
const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'

const nowSec = () => Math.floor(Date.now() / 1000)
const linkOn = (env) => Boolean(env) && env.ASN_LINK_ENABLED === '1'
const endsAt = (now, until) => (until === undefined ? now + LINK_CONN_SECONDS : Math.min(now + LINK_CONN_SECONDS, until))
const isLinkId = (v) => typeof v === 'string' && LINK_ID.test(v)

function isWebSocketUpgrade(req) {
  return req.method === 'GET' && (req.headers.get('upgrade') || '').toLowerCase() === 'websocket'
}

function b64uBytes(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  const std = text.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

async function verifyClaims(secret, token, scope, maxTtl, now) {
  if (!secret || typeof token !== 'string' || token.length > LINK_TOKEN_MAX_LENGTH) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const decoder = new TextDecoder()
    const head = JSON.parse(decoder.decode(b64uBytes(parts[0])))
    if (!head || head.alg !== 'HS256') return null
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
    const sig = b64uBytes(parts[2])
    if (!sig || !(await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(parts[0] + '.' + parts[1])))) return null
    const c = JSON.parse(decoder.decode(b64uBytes(parts[1])))
    if (!c || c.asn_scope !== scope || !isLinkId(c.asn_tenant)) return null
    if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp <= now || c.exp - c.iat > maxTtl || c.iat > now + LINK_IAT_SKEW) return null
    return c
  } catch {
    return null
  }
}

async function verifyLinkToken(secret, token, now) {
  const c = await verifyClaims(secret, token, LINK_SCOPE, LINK_TOKEN_MAX_TTL, now)
  if (!c || !isLinkId(c.asn_node) || !isLinkId(c.jti)) return null
  if (c.asn_until !== undefined && !(Number.isInteger(c.asn_until) && c.asn_until > now)) return null
  return { tenant: c.asn_tenant, node: c.asn_node, jti: c.jti, iat: c.iat, exp: c.exp, until: c.asn_until, key: LINK_KEY_TAG.test(c.asn_key) ? c.asn_key : '' }
}

const uplinkOn = (env) => Boolean(env && env.ASN_LINK_UPLINK_ENABLED === '1' && env[LINK_UPLINK_SECRET_ENV])

async function verifyLinkTokenRotating(env, token, now) {
  if (!env || !env[LINK_SECRET_ENV]) return null
  return (await verifyLinkToken(env[LINK_SECRET_ENV], token, now)) ?? (await verifyLinkToken(env[LINK_SECRET_PREVIOUS_ENV], token, now))
}

function uplinkIdentity(req) {
  const key = req.headers.get(LINK_H_KEY) || ''
  return key ? { key } : { origin: (req.headers.get('origin') || '').slice(0, 200), agent: (req.headers.get('user-agent') || '').slice(0, 300) }
}

const toB64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function signClaims(secret, claims) {
  const encoder = new TextEncoder()
  const text = [{ alg: 'HS256', typ: 'JWT' }, claims].map((part) => toB64u(encoder.encode(JSON.stringify(part)))).join('.')
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return text + '.' + toB64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text))))
}

async function callRelay(env, conn, action, bytes) {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), LINK_UPLINK_TIMEOUT_MS)
  try {
    const iat = nowSec()
    const token = await signClaims(env[LINK_UPLINK_SECRET_ENV], {
      asn_scope: LINK_UPLINK_SCOPE, asn_tenant: conn.tenant, asn_node: conn.node, ...(conn.key ? { asn_key: conn.key } : {}),
      jti: crypto.randomUUID(), iat, exp: iat + LINK_UPLINK_TTL, bh: await sha256B64u(bytes),
    })
    const res = await fetch(`${SUPABASE}/functions/v1/relay?action=${action}`, {
      method: 'POST', headers: { [LINK_UPLINK_HEADER]: token, 'content-type': 'application/json' }, body: bytes, redirect: 'manual', signal: abort.signal,
    })
    const raw = await readCapped(res, LINK_UPLINK_RES_MAX_BYTES)
    return raw ? { status: res.status, b: JSON.parse(new TextDecoder().decode(raw)) } : { status: 502, b: { error: 'response_too_large' } }
  } catch {
    return abort.signal.aborted ? { status: 504, b: { error: 'timeout' } } : { status: 502, b: { error: 'unreachable' } }
  } finally {
    clearTimeout(timer)
  }
}

function answer(ws, id, status, b) {
  if (!(ws.deserializeAttachment()?.connExp > nowSec())) return
  const ok = status >= 200 && status < 300
  sendQuiet(ws, JSON.stringify({ v: 1, t: 'res', id, ok, status, ...(ok ? {} : { err: typeof b?.error === 'string' ? b.error : 'failed' }), b }))
}

function linkCredential(req) {
  const values = (req.headers.get('sec-websocket-protocol') || '').split(',').map((v) => v.trim()).filter(Boolean)
  if (values.length !== 2 || !values.includes(LINK_PROTOCOL)) return null
  return values.find((v) => v !== LINK_PROTOCOL) ?? null
}

const unauthorized = () => new Response(null, { status: 401, headers: { 'cache-control': 'no-store' } })

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function parseInternal(text) {
  let c
  try {
    c = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(c) || c.v !== 1) return null
  if (c.op === 'revoke') return c.node === undefined || (typeof c.node === 'string' && LINK_ID.test(c.node)) ? { op: 'revoke', node: c.node } : null
  if (c.op !== 'push' || !Array.isArray(c.nodes) || !c.nodes.length || c.nodes.length > LINK_INTERNAL_MAX_NODES) return null
  if (!c.nodes.every((n) => typeof n === 'string' && LINK_ID.test(n))) return null
  return isRecord(c.frame) && c.frame.v === 1 && typeof c.frame.t === 'string' ? { op: 'push', nodes: c.nodes, frame: c.frame } : null
}

function closeQuiet(ws, code, reason) {
  try {
    ws.close(code, reason)
  } catch {
    return
  }
}

function sendQuiet(ws, text) {
  try {
    ws.send(text)
    return true
  } catch {
    return false
  }
}

function retire(ws, code, reason) {
  ws.serializeAttachment({ ...ws.deserializeAttachment(), connExp: 0 })
  closeQuiet(ws, code, reason)
}

export class AccountLink {
  constructor(state, env) {
    this.state = state
    this.env = env
    this.turn = Promise.resolve()
    this.inflight = new Map()
  }

  connections() {
    const now = nowSec()
    return this.state
      .getWebSockets()
      .map((ws) => ({ ws, ...ws.deserializeAttachment() }))
      .filter((c) => LINK_ID.test(c.node || '') && c.connExp > now)
  }

  replaceNode(node) {
    let up
    for (const c of this.connections()) {
      if (c.node !== node) continue
      up = c.up
      sendQuiet(c.ws, LINK_REPLACED)
      retire(c.ws, LINK_CLOSE_REPLACED, 'replaced')
    }
    return up
  }

  async recent(key, keep) {
    const saved = (await this.state.storage.get(key)) ?? new Map()
    const now = nowSec()
    return new Map([...saved].filter(([, at]) => at + keep > now))
  }

  revocations() {
    return this.recent(LINK_REVOKED_KEY, LINK_REVOKE_KEEP)
  }

  async saveRevocations(revoked) {
    if (revoked.size) await this.state.storage.put(LINK_REVOKED_KEY, revoked)
    else await this.state.storage.delete(LINK_REVOKED_KEY)
  }

  inTurn(work) {
    const done = this.turn.then(work)
    this.turn = Promise.allSettled([done])
    return done
  }

  spend(jti, exp) {
    return this.inTurn(async () => {
      const used = await this.recent(LINK_USED_KEY, LINK_USED_KEEP)
      if (used.has(jti) || exp + LINK_USED_KEEP <= nowSec()) return false
      if (used.size >= LINK_USED_MAX) {
        console.warn('link used_full')
        return false
      }
      await this.state.storage.put(LINK_USED_KEY, used.set(jti, exp))
      return true
    })
  }

  forgetUsed() {
    return this.inTurn(async () => {
      const used = await this.recent(LINK_USED_KEY, LINK_USED_KEEP)
      if (used.size) await this.state.storage.put(LINK_USED_KEY, used)
      else await this.state.storage.delete(LINK_USED_KEY)
    })
  }

  async revoke(node, at) {
    const revoked = await this.revocations()
    const target = node ?? LINK_ALL_NODES
    const until = Math.max(at + LINK_REVOKE_GRACE, revoked.get(target) ?? 0)
    await this.saveRevocations(revoked.set(target, until))
    const hit = this.connections().filter((c) => (node === undefined || c.node === node) && !(c.tokenIat > until))
    for (const c of hit) retire(c.ws, 4401, 'unauthorized')
    await this.schedule()
    return hit.length
  }

  push(nodes, frame) {
    const text = JSON.stringify(frame)
    const wanted = new Set(nodes)
    return this.connections()
      .filter((c) => wanted.has(c.node))
      .filter((c) => sendQuiet(c.ws, text)).length
  }

  async internal(req) {
    const at = Number(req.headers.get(LINK_H_IAT))
    const command = parseInternal(await req.text())
    if (!command || !Number.isInteger(at)) return Response.json({ error: 'bad_request' }, { status: 400 })
    if (command.op === 'revoke') return Response.json({ ok: true, closed: await this.revoke(command.node, at) })
    return Response.json({ ok: true, delivered: this.push(command.nodes, command.frame) })
  }

  shutdown() {
    for (const ws of this.state.getWebSockets()) retire(ws, 4401, 'disabled')
  }

  async fetch(req) {
    if (!linkOn(this.env)) {
      this.shutdown()
      return new Response('Not Found', { status: 404 })
    }
    if (req.method === 'POST') return this.internal(req)
    if (!isWebSocketUpgrade(req)) {
      return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
    }
    const tenant = req.headers.get(LINK_H_TENANT)
    const node = req.headers.get(LINK_H_NODE)
    const tokenIat = Number(req.headers.get(LINK_H_IAT))
    const tokenExp = Number(req.headers.get(LINK_H_EXP))
    const until = req.headers.has(LINK_H_UNTIL) ? Number(req.headers.get(LINK_H_UNTIL)) : undefined
    const jti = req.headers.get(LINK_H_JTI)
    if (![tenant, node, jti].every(isLinkId) || !(tokenIat > 0) || !Number.isInteger(tokenExp)) return unauthorized()
    if (until !== undefined && !(Number.isInteger(until) && until > nowSec())) return unauthorized()
    if (!(await this.spend(jti, tokenExp))) return unauthorized()
    const revoked = await this.revocations()
    if (tokenIat <= Math.max(revoked.get(node) ?? 0, revoked.get(LINK_ALL_NODES) ?? 0)) return unauthorized()
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    const up = this.replaceNode(node)
    const uplink = uplinkOn(this.env) ? { up, ...uplinkIdentity(req) } : {}
    server.serializeAttachment({ tenant, node, conn: crypto.randomUUID(), tokenIat, tokenExp, connExp: endsAt(nowSec(), until), ...uplink })
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LINK_PING, LINK_PONG))
    this.state.acceptWebSocket(server)
    await this.schedule()
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': LINK_PROTOCOL } })
  }

  async schedule() {
    const stale = [...(await this.revocations()).values()].map((at) => at + LINK_REVOKE_KEEP)
    const due = [...this.connections().map((c) => c.connExp), ...stale]
    if (due.length) await this.state.storage.setAlarm(Math.min(...due) * 1000)
  }

  async alarm() {
    if (!linkOn(this.env)) this.shutdown()
    else this.closeExpired()
    await this.saveRevocations(await this.revocations())
    await this.forgetUsed()
    await this.schedule()
  }

  closeExpired() {
    const now = nowSec()
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment()
      if (!att || !(att.connExp > now)) closeQuiet(ws, 4401, 'expired')
    }
  }

  async webSocketMessage(ws, message) {
    if (!linkOn(this.env)) return this.shutdown()
    const att = ws.deserializeAttachment()
    const now = nowSec()
    if (!att || !(att.connExp > now)) return closeQuiet(ws, 4401, 'expired')
    const uplink = uplinkOn(this.env)
    const max = LINK_TOKEN_MAX_LENGTH + 64
    if (typeof message !== 'string' || message.length > (uplink ? LINK_UPLINK_FRAME_MAX : max)) return closeQuiet(ws, 1009, 'too large')
    let msg
    try {
      msg = JSON.parse(message)
    } catch {
      return
    }
    if (uplink && isRecord(msg) && msg.v === 1 && msg.t === 'req') return this.uplink(ws, msg)
    if (message.length > max) return closeQuiet(ws, 1009, 'too large')
    if (!msg || msg.t !== 'renew') return
    const claims = await verifyLinkTokenRotating(this.env, msg.token, now)
    const fits = claims && claims.tenant === att.tenant && claims.node === att.node && claims.exp > att.tokenExp
    const accepted = fits && (await this.spend(claims.jti, claims.exp))
    const current = ws.deserializeAttachment()
    if (!(current.connExp > now)) return
    if (!accepted) return retire(ws, 4401, 'unauthorized')
    const connExp = endsAt(now, claims.until)
    ws.serializeAttachment({ ...current, tokenIat: claims.iat, tokenExp: claims.exp, connExp, ...(uplink && claims.key ? { key: claims.key } : {}) })
    await this.schedule()
    ws.send(JSON.stringify({ t: 'renewed', exp: connExp }))
  }

  async uplink(ws, msg) {
    if (typeof msg.id !== 'string' || !LINK_ID.test(msg.id)) return
    const { id } = msg
    const conn = ws.deserializeAttachment()
    const mine = this.inflight.get(conn.conn) ?? new Set()
    if (mine.has(id)) return
    const minute = Math.floor(nowSec() / 60)
    const used = conn.up?.[0] === minute ? conn.up[1] : 0
    if (used >= LINK_UPLINK_PER_MINUTE) return answer(ws, id, 429, { error: 'rate_limited' })
    ws.serializeAttachment({ ...conn, up: [minute, used + 1] })
    const total = [...this.inflight.values()].reduce((sum, ids) => sum + ids.size, 0)
    if (mine.size >= LINK_UPLINK_PER_CONN || total >= LINK_UPLINK_PER_OBJECT) return answer(ws, id, 429, { error: 'busy' })
    if (typeof msg.a !== 'string' || !LINK_UPLINK_ACTION.test(msg.a)) return answer(ws, id, 400, { error: 'bad_request' })
    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, a: msg.a, q: msg.q, b: msg.b, s: msg.s, d: msg.d, o: conn.origin, ua: conn.agent }))
    if (bytes.byteLength > LINK_UPLINK_MAX_BYTES) return answer(ws, id, 413, { error: 'too_large' })
    this.inflight.set(conn.conn, mine.add(id))
    const { status, b } = await callRelay(this.env, conn, msg.a, bytes)
    mine.delete(id)
    if (!mine.size) this.inflight.delete(conn.conn)
    answer(ws, id, status, b)
  }

  webSocketClose(ws, code) {
    closeQuiet(ws, code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, 'closed')
  }
}

async function forwardLink(req, env) {
  if (!linkOn(env)) return new Response('Not Found', { status: 404 })
  if (!isWebSocketUpgrade(req)) {
    return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
  }
  if (!env.ASN_LINK || !env[LINK_SECRET_ENV]) return new Response('Service Unavailable', { status: 503 })
  const claims = await verifyLinkTokenRotating(env, linkCredential(req), nowSec())
  if (!claims) return unauthorized()
  const headers = new Headers(req.headers)
  headers.set(LINK_H_TENANT, claims.tenant)
  headers.set(LINK_H_NODE, claims.node)
  headers.set(LINK_H_IAT, String(claims.iat))
  headers.set(LINK_H_EXP, String(claims.exp))
  headers.set(LINK_H_JTI, claims.jti)
  if (claims.until === undefined) headers.delete(LINK_H_UNTIL)
  else headers.set(LINK_H_UNTIL, String(claims.until))
  headers.set(LINK_H_KEY, claims.key)
  headers.set('sec-websocket-protocol', LINK_PROTOCOL)
  const stub = env.ASN_LINK.get(env.ASN_LINK.idFromName(claims.tenant))
  return stub.fetch(new Request(req, { headers }))
}

async function readCapped(req, max) {
  if (!req.body) return new Uint8Array(0)
  const chunks = []
  let size = 0
  for await (const chunk of req.body) {
    size += chunk.byteLength
    if (size > max) return null
    chunks.push(chunk)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

async function sha256B64u(bytes) {
  return toB64u(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

async function forwardInternal(req, env) {
  const secret = env && env[LINK_INTERNAL_SECRET_ENV]
  if (!secret) return new Response('Not Found', { status: 404 })
  const bearer = (req.headers.get('authorization') || '').match(/^Bearer (\S+)$/)
  const claims = req.method === 'POST' && bearer ? await verifyClaims(secret, bearer[1], LINK_INTERNAL_SCOPE, LINK_INTERNAL_MAX_TTL, nowSec()) : null
  const account = () => env.ASN_LINK.get(env.ASN_LINK.idFromName(claims.asn_tenant))
  if (!linkOn(env)) {
    if (claims && env.ASN_LINK) await account().fetch(new Request(req.url, { method: 'POST' }))
    return new Response('Not Found', { status: 404 })
  }
  if (!claims) return unauthorized()
  if (!env.ASN_LINK) return new Response('Service Unavailable', { status: 503 })
  const body = await readCapped(req, LINK_INTERNAL_MAX_BYTES)
  if (!body) return new Response('Payload Too Large', { status: 413 })
  if (claims.bh !== (await sha256B64u(body))) return unauthorized()
  return account().fetch(new Request(req.url, { method: 'POST', headers: { [LINK_H_IAT]: String(claims.iat) }, body }))
}

const SITE = 'https://myasn.app'
const SITE_PATHS = new Set(['/skill/asn-cloud-agent.md', '/skill/version.json', '/link/config.mjs'])
const SITE_HEADERS = ['accept', 'accept-encoding', 'if-none-match', 'if-modified-since', 'range', 'user-agent']

async function forwardSite(req, u) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  const headers = new Headers()
  for (const name of SITE_HEADERS) {
    const value = req.headers.get(name)
    if (value) headers.set(name, value)
  }
  return fetch(SITE + u.pathname + u.search, { method: req.method, headers, redirect: 'manual' })
}

const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'
const EXPLORE_CONTENT = '/explore/content.json'
const EXPLORE_IMAGE = /^\/explore\/img\/([a-z0-9][a-z0-9_-]{0,60}\.(webp|png))$/
const EXPLORE_IMAGE_TYPES = { webp: 'image/webp', png: 'image/png' }
const EXPLORE_CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'etag' }
const EXPLORE_YEAR = 'public, max-age=31536000, immutable'

async function exploreCached(key, ctx, load) {
  const hit = await caches.default.match(key)
  if (hit) return hit
  const res = await load()
  if (res && res.status === 200) ctx.waitUntil(caches.default.put(key, res.clone()))
  return res
}

async function loadExploreContent() {
  const res = await fetch(SUPABASE + '/functions/v1/relay?action=explore_content', { headers: { accept: 'application/json' }, redirect: 'manual' })
  const etag = res.headers.get('etag')
  if (res.status !== 200 || !etag) return null
  return new Response(await res.text(), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', etag } })
}

async function loadExploreImage(name, type) {
  const res = await fetch(SUPABASE + '/storage/v1/object/public/explore/' + name, { redirect: 'manual' })
  if (res.status !== 200) return null
  return new Response(res.body, { headers: { 'content-type': type, 'cache-control': EXPLORE_YEAR, etag: `"${name}"` } })
}

function etagMatches(req, etag) {
  const sent = (req.headers.get('if-none-match') || '').split(',').map((v) => v.trim().replace(/^W\//, ''))
  return sent.includes(etag.replace(/^W\//, ''))
}

async function serveExplore(req, u, ctx, image) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...EXPLORE_CORS, 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': 'if-none-match', 'access-control-max-age': '86400' } })
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD, OPTIONS' } })
  }
  const key = u.origin + u.pathname
  const res = await exploreCached(key, ctx, () => (image ? loadExploreImage(image[1], EXPLORE_IMAGE_TYPES[image[2]]) : loadExploreContent()))
  if (!res) return new Response(null, { status: image ? 404 : 503, headers: { ...EXPLORE_CORS, 'cache-control': 'no-store' } })
  const etag = res.headers.get('etag')
  const headers = { ...EXPLORE_CORS, 'cache-control': image ? EXPLORE_YEAR : 'no-cache', etag, 'x-content-type-options': 'nosniff' }
  if (etagMatches(req, etag)) return new Response(null, { status: 304, headers })
  return new Response(req.method === 'HEAD' ? null : res.body, { headers: { ...headers, 'content-type': res.headers.get('content-type') } })
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url)
    if (u.pathname === '/link') return forwardLink(req, env)
    if (u.pathname === LINK_INTERNAL_PATH) return forwardInternal(req, env)
    if (SITE_PATHS.has(u.pathname)) return forwardSite(req, u)
    const image = EXPLORE_IMAGE.exec(u.pathname)
    if (image || u.pathname === EXPLORE_CONTENT) return serveExplore(req, u, ctx, image)
    const path = u.pathname.startsWith('/v1/') ? u.pathname : '/v1/relay' + (u.pathname === '/' ? '' : u.pathname)
    const direct = /^\/(auth|realtime|storage|rest|graphql)\/v1(\/|$)/.test(u.pathname)
    const target = direct ? SUPABASE + u.pathname + u.search : SUPABASE + '/functions' + path + u.search
    const headers = new Headers(req.headers)
    headers.delete('host')
    const cip = req.headers.get('cf-connecting-ip')
    if (cip) headers.set('x-forwarded-for', cip)
    else headers.delete('x-forwarded-for')
    headers.set('x-asn-entry-host', 'relay.myasn.app')
    headers.delete('x-asn-client-ip')
    headers.delete('x-asn-proxy-key')
    const proxyKey = env && env.ASN_PROXY_KEY
    if (cip && proxyKey && !direct) {
      headers.set('x-asn-client-ip', cip)
      headers.set('x-asn-proxy-key', proxyKey)
    }
    const init = { method: req.method, headers, redirect: 'manual' }
    if (req.method !== 'GET' && req.method !== 'HEAD') init.body = req.body
    return fetch(target, init)
  }
}
