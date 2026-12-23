const LINK_TEST_ACCOUNT = 'test-account'

function isWebSocketUpgrade(req) {
  return req.method === 'GET' && (req.headers.get('upgrade') || '').toLowerCase() === 'websocket'
}

export class AccountLink {
  constructor(state, env) {
    this.state = state
    this.env = env
  }

  async fetch(req) {
    if (!isWebSocketUpgrade(req)) {
      return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage() {}

  webSocketClose(ws, code) {
    ws.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, 'closed')
  }
}

async function forwardLink(req, env) {
  if (!env || env.ASN_LINK_ENABLED !== '1') return new Response('Not Found', { status: 404 })
  if (!isWebSocketUpgrade(req)) {
    return new Response('Upgrade Required', { status: 426, headers: { upgrade: 'websocket' } })
  }
  if (!env.ASN_LINK) return new Response('Service Unavailable', { status: 503 })
  const stub = env.ASN_LINK.get(env.ASN_LINK.idFromName(LINK_TEST_ACCOUNT))
  return stub.fetch(req)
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

export default {
  async fetch(req, env) {
    const u = new URL(req.url)
    if (u.pathname === '/link') return forwardLink(req, env)
    if (SITE_PATHS.has(u.pathname)) return forwardSite(req, u)
    const path = u.pathname.startsWith('/v1/') ? u.pathname : '/v1/relay' + (u.pathname === '/' ? '' : u.pathname)
    const sb = 'https://etccgmkrosbzpltudlgt.supabase.co'
    const direct = /^\/(auth|realtime|storage|rest|graphql)\/v1(\/|$)/.test(u.pathname)
    const target = direct ? sb + u.pathname + u.search : sb + '/functions' + path + u.search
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
