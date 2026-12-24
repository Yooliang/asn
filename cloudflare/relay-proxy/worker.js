const LINK_PROTOCOL = 'asn-link.v1'
const LINK_SECRET_ENV = 'ASN_LINK_TOKEN_SECRET'
const LINK_SECRET_PREVIOUS_ENV = 'ASN_LINK_TOKEN_SECRET_PREVIOUS'
const LINK_SCOPE = 'link'
const LINK_TOKEN_MAX_TTL = 120
const LINK_TOKEN_MAX_LENGTH = 2048
const LINK_CONN_SECONDS = 1800
const LINK_IAT_SKEW = 60
const LINK_ID = /^[A-Za-z0-9_-]{1,64}$/
const LINK_H_TENANT = 'x-asn-link-tenant'
const LINK_H_NODE = 'x-asn-link-node'
const LINK_H_EXP = 'x-asn-link-exp'
const LINK_PING = '{"v":1,"t":"ping"}'
const LINK_PONG = '{"v":1,"t":"pong"}'
const LINK_REPLACED = '{"v":1,"t":"replaced"}'
const LINK_CLOSE_REPLACED = 4409

const nowSec = () => Math.floor(Date.now() / 1000)

function isWebSocketUpgrade(req) {
  return req.method === 'GET' && (req.headers.get('upgrade') || '').toLowerCase() === 'websocket'
}

function b64uBytes(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  const std = text.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

async function verifyLinkToken(secret, token, now) {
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
    if (!c || c.asn_scope !== LINK_SCOPE || !LINK_ID.test(c.asn_tenant) || !LINK_ID.test(c.asn_node)) return null
    if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp <= now || c.exp - c.iat > LINK_TOKEN_MAX_TTL || c.iat > now + LINK_IAT_SKEW) return null
    return { tenant: c.asn_tenant, node: c.asn_node, exp: c.exp }
  } catch {
    return null
  }
}

async function verifyLinkTokenRotating(env, token, now) {
  if (!env || !env[LINK_SECRET_ENV]) return null
  return (await verifyLinkToken(env[LINK_SECRET_ENV], token, now)) ?? (await verifyLinkToken(env[LINK_SECRET_PREVIOUS_ENV], token, now))
}

function linkCredential(req) {
  const values = (req.headers.get('sec-websocket-protocol') || '').split(',').map((v) => v.trim()).filter(Boolean)
  if (values.length !== 2 || !values.includes(LINK_PROTOCOL)) return null
  return values.find((v) => v !== LINK_PROTOCOL) ?? null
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
  }

  connections() {
    const now = nowSec()
    return this.state
      .getWebSockets()
      .map((ws) => ({ ws, ...ws.deserializeAttachment() }))
      .filter((c) => LINK_ID.test(c.node || '') && c.connExp > now)
  }

  replaceNode(node) {
    for (const c of this.connections()) {
      if (c.node !== node) continue
      sendQuiet(c.ws, LINK_REPLACED)
      retire(c.ws, LINK_CLOSE_REPLACED, 'replaced')
    }
  }

  async fetch(req) {
    if (!isWebSocketUpgrade(req)) {
      return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
    }
    const tenant = req.headers.get(LINK_H_TENANT)
    const node = req.headers.get(LINK_H_NODE)
    const tokenExp = Number(req.headers.get(LINK_H_EXP))
    if (!LINK_ID.test(tenant || '') || !LINK_ID.test(node || '') || !Number.isInteger(tokenExp)) {
      return new Response(null, { status: 401, headers: { 'cache-control': 'no-store' } })
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.replaceNode(node)
    server.serializeAttachment({ tenant, node, conn: crypto.randomUUID(), tokenExp, connExp: nowSec() + LINK_CONN_SECONDS })
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LINK_PING, LINK_PONG))
    this.state.acceptWebSocket(server)
    await this.scheduleExpiry()
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': LINK_PROTOCOL } })
  }

  async scheduleExpiry() {
    const exps = this.connections().map((c) => c.connExp)
    if (exps.length) await this.state.storage.setAlarm(Math.min(...exps) * 1000)
  }

  async alarm() {
    const now = nowSec()
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment()
      if (!att || !(att.connExp > now)) closeQuiet(ws, 4401, 'expired')
    }
    await this.scheduleExpiry()
  }

  async webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment()
    const now = nowSec()
    if (!att || !(att.connExp > now)) return closeQuiet(ws, 4401, 'expired')
    if (typeof message !== 'string' || message.length > LINK_TOKEN_MAX_LENGTH + 64) return closeQuiet(ws, 1009, 'too large')
    let msg
    try {
      msg = JSON.parse(message)
    } catch {
      return
    }
    if (!msg || msg.t !== 'renew') return
    const claims = await verifyLinkTokenRotating(this.env, msg.token, now)
    if (!claims || claims.tenant !== att.tenant || claims.node !== att.node || claims.exp <= att.tokenExp) {
      return retire(ws, 4401, 'unauthorized')
    }
    const connExp = now + LINK_CONN_SECONDS
    ws.serializeAttachment({ ...att, tokenExp: claims.exp, connExp })
    await this.scheduleExpiry()
    ws.send(JSON.stringify({ t: 'renewed', exp: connExp }))
  }

  webSocketClose(ws, code) {
    closeQuiet(ws, code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, 'closed')
  }
}

async function forwardLink(req, env) {
  if (!env || env.ASN_LINK_ENABLED !== '1') return new Response('Not Found', { status: 404 })
  if (!isWebSocketUpgrade(req)) {
    return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
  }
  if (!env.ASN_LINK || !env[LINK_SECRET_ENV]) return new Response('Service Unavailable', { status: 503 })
  const claims = await verifyLinkTokenRotating(env, linkCredential(req), nowSec())
  if (!claims) return new Response(null, { status: 401, headers: { 'cache-control': 'no-store' } })
  const headers = new Headers(req.headers)
  headers.set(LINK_H_TENANT, claims.tenant)
  headers.set(LINK_H_NODE, claims.node)
  headers.set(LINK_H_EXP, String(claims.exp))
  headers.set('sec-websocket-protocol', LINK_PROTOCOL)
  const stub = env.ASN_LINK.get(env.ASN_LINK.idFromName(claims.tenant))
  return stub.fetch(new Request(req, { headers }))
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
