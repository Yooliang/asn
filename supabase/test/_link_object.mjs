import crypto from 'node:crypto'

const ENTRY = 'https://relay.myasn.app'
export const SECRET = 'link-test-secret-'.padEnd(40, 'z')
export const TENANT = 'aaaaaaaa-0000-4000-8000-000000000001'
export const NODE = 'wrk9b2'
export const PROTO = 'asn-link.v1'
export const now = () => Math.floor(Date.now() / 1000)
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

export function sign(claims = {}, { secret = SECRET, alg = 'HS256' } = {}) {
  const iat = now()
  const body = { asn_scope: 'link', asn_tenant: TENANT, asn_node: NODE, jti: crypto.randomUUID(), iat, exp: iat + 60, ...claims }
  const head = b64u({ alg, typ: 'JWT' })
  const payload = b64u(body)
  const sig = crypto.createHmac('sha256', secret).update(head + '.' + payload).digest('base64url')
  return `${head}.${payload}.${sig}`
}

export function fakeSocket(attachment) {
  const ws = {
    attachment,
    closes: [],
    sent: [],
    serializeAttachment(v) {
      this.attachment = structuredClone(v)
    },
    deserializeAttachment() {
      return structuredClone(this.attachment)
    },
    close(code, reason) {
      this.closes.push([code, reason])
    },
    send(text) {
      this.sent.push(text)
    },
  }
  return ws
}

export function fakeState(sockets = []) {
  const state = {
    sockets,
    alarms: [],
    acceptWebSocket(ws) {
      this.sockets.push(ws)
    },
    getWebSocketAutoResponseTimestamp(ws) {
      return ws.heardAt ?? null
    },
    getWebSockets() {
      return this.sockets
    },
    setWebSocketAutoResponse(pair) {
      this.autoResponse = pair
    },
    saved: new Map(),
    storage: {
      async setAlarm(ms) {
        state.alarms.push(ms)
      },
      async get(key) {
        return structuredClone(state.saved.get(key))
      },
      async put(key, value) {
        state.saved.set(key, structuredClone(value))
      },
      async delete(key) {
        return state.saved.delete(key)
      },
    },
  }
  return state
}

export async function deliver(state, link, ws, text) {
  if (state.autoResponse && text === state.autoResponse.request) {
    ws.heardAt = new Date()
    ws.sent.push(state.autoResponse.response)
    return 'auto'
  }
  await link.webSocketMessage(ws, text)
  return 'woken'
}

export async function onPlatform(run) {
  const pairs = []
  const real = { WebSocketPair: globalThis.WebSocketPair, Response: globalThis.Response, WebSocketRequestResponsePair: globalThis.WebSocketRequestResponsePair }
  globalThis.WebSocketPair = class {
    constructor() {
      this[0] = { side: 'client' }
      this[1] = fakeSocket()
      pairs.push({ client: this[0], server: this[1] })
    }
  }
  globalThis.WebSocketRequestResponsePair = class {
    constructor(request, response) {
      this.request = request
      this.response = response
    }
  }
  globalThis.Response = class {
    constructor(body, init = {}) {
      this.body = body
      this.status = init.status
      this.webSocket = init.webSocket
      this.headers = new Headers(init.headers)
    }
  }
  try {
    return await run(pairs)
  } finally {
    Object.assign(globalThis, real)
  }
}

export const opening = (headers) => new Request(ENTRY + '/link', { headers: { upgrade: 'websocket', ...headers } })

export const accept = (link, headers) =>
  onPlatform(async (pairs) => {
    const res = await link.fetch(opening(headers))
    return { res, client: pairs[0]?.client, server: pairs[0]?.server }
  })

export const inner = (extra = {}) => ({ 'x-asn-link-tenant': TENANT, 'x-asn-link-node': NODE, 'x-asn-link-iat': String(now()), 'x-asn-link-exp': String(now() + 60), 'x-asn-link-jti': crypto.randomUUID(), ...extra })
