import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'

const ENTRY = 'https://relay.myasn.app'
const SECRET = 'link-test-secret-'.padEnd(40, 'z')
const TENANT = 'aaaaaaaa-0000-4000-8000-000000000001'
const NODE = 'wrk9b2'
const PROTO = 'asn-link.v1'
const now = () => Math.floor(Date.now() / 1000)
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

function sign(claims = {}, { secret = SECRET, alg = 'HS256' } = {}) {
  const iat = now()
  const body = { asn_scope: 'link', asn_tenant: TENANT, asn_node: NODE, iat, exp: iat + 60, ...claims }
  const head = b64u({ alg, typ: 'JWT' })
  const payload = b64u(body)
  const sig = crypto.createHmac('sha256', secret).update(head + '.' + payload).digest('base64url')
  return `${head}.${payload}.${sig}`
}

function linkEnv(overrides = {}) {
  const seen = { names: [], requests: [] }
  const env = {
    ASN_LINK_ENABLED: '1',
    ASN_LINK_TOKEN_SECRET: SECRET,
    ASN_LINK: {
      idFromName(name) {
        seen.names.push(name)
        return name
      },
      get(id) {
        return {
          async fetch(req) {
            seen.requests.push({ id, headers: Object.fromEntries(req.headers) })
            return new Response(null, { status: 204 })
          },
        }
      },
    },
    ...overrides,
  }
  return { env, seen }
}

const upgrade = (protocol, extra = {}) =>
  new Request(ENTRY + '/link', { headers: { upgrade: 'websocket', ...(protocol === undefined ? {} : { 'sec-websocket-protocol': protocol }), ...extra } })

test('#6210 升級前驗憑證：沒帶、格式錯、簽章錯、演算法不對、用途不對、過期、效期太長、帳號不合規一律同一個空的 401，不碰物件', async () => {
  const good = sign()
  const cases = {
    沒帶標頭: undefined,
    只有協定名: PROTO,
    只有憑證: good,
    三個值: `${PROTO}, ${good}, x`,
    兩個都是協定名: `${PROTO}, ${PROTO}`,
    憑證格式錯: `${PROTO}, abc.def`,
    簽章錯: `${PROTO}, ${sign({}, { secret: 'y'.repeat(40) })}`,
    演算法不對: `${PROTO}, ${sign({}, { alg: 'none' })}`,
    用途不對: `${PROTO}, ${sign({ asn_scope: 'presence' })}`,
    已過期: `${PROTO}, ${sign({ iat: now() - 200, exp: now() - 100 })}`,
    效期太長: `${PROTO}, ${sign({ exp: now() + 1800 })}`,
    簽發時間在未來: `${PROTO}, ${sign({ iat: now() + 600, exp: now() + 660 })}`,
    帳號不合規: `${PROTO}, ${sign({ asn_tenant: 'a/b' })}`,
    節點空: `${PROTO}, ${sign({ asn_node: '' })}`,
    過長: `${PROTO}, ${good}${'a'.repeat(3000)}`,
  }
  const bodies = new Set()
  for (const [name, protocol] of Object.entries(cases)) {
    const { env, seen } = linkEnv()
    const res = await worker.fetch(upgrade(protocol), env)
    assert.equal(res.status, 401, name)
    bodies.add((await res.text()) + '|' + [...res.headers].map(([k, v]) => k + v).join(','))
    assert.deepEqual(seen.names, [], name)
    assert.deepEqual(seen.requests, [], name)
  }
  assert.equal(bodies.size, 1, '所有失敗的回應完全相同，不洩漏原因')
})

test('#6210 驗過才轉給物件：物件名取自憑證的帳號，客戶端自帶的內部標頭被蓋掉，憑證不再往下傳', async () => {
  const { env, seen } = linkEnv()
  const token = sign()
  const res = await worker.fetch(
    upgrade(`${token}, ${PROTO}`, { 'x-asn-link-tenant': 'evil', 'x-asn-link-node': 'evil', 'x-asn-link-exp': '1' }),
    env,
  )
  assert.equal(res.status, 204)
  assert.deepEqual(seen.names, [TENANT])
  const [sent] = seen.requests
  assert.equal(sent.id, TENANT)
  assert.equal(sent.headers['x-asn-link-tenant'], TENANT)
  assert.equal(sent.headers['x-asn-link-node'], NODE)
  assert.equal(Number(sent.headers['x-asn-link-exp']) > now(), true)
  assert.equal(sent.headers['sec-websocket-protocol'], PROTO)
  assert.equal(JSON.stringify(sent.headers).includes(token), false)
})

test('#6210 旗標開但沒設驗證機密時回 503，不轉給物件、不放行', async () => {
  const { env, seen } = linkEnv({ ASN_LINK_TOKEN_SECRET: undefined })
  const res = await worker.fetch(upgrade(`${PROTO}, ${sign()}`), env)
  assert.equal(res.status, 503)
  assert.deepEqual(seen.names, [])
})

function fakeSocket(attachment) {
  const ws = {
    attachment,
    closes: [],
    sent: [],
    serializeAttachment(v) {
      this.attachment = v
    },
    deserializeAttachment() {
      return this.attachment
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

function fakeState(sockets = []) {
  const state = {
    sockets,
    alarms: [],
    acceptWebSocket(ws) {
      this.sockets.push(ws)
    },
    getWebSockets() {
      return this.sockets
    },
    storage: {
      async setAlarm(ms) {
        state.alarms.push(ms)
      },
    },
  }
  return state
}

async function accept(link, headers) {
  const client = { side: 'client' }
  const server = fakeSocket()
  const RealPair = globalThis.WebSocketPair
  const RealResponse = globalThis.Response
  globalThis.WebSocketPair = class {
    constructor() {
      this[0] = client
      this[1] = server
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
    const res = await link.fetch(new Request(ENTRY + '/link', { headers: { upgrade: 'websocket', ...headers } }))
    return { res, client, server }
  } finally {
    globalThis.WebSocketPair = RealPair
    globalThis.Response = RealResponse
  }
}

const inner = (extra = {}) => ({ 'x-asn-link-tenant': TENANT, 'x-asn-link-node': NODE, 'x-asn-link-exp': String(now() + 60), ...extra })

test('#6210 物件接下連線：回 101 並只選協定名、不回憑證，附掛帳號與到期時間並排到期的鬧鐘', async () => {
  const state = fakeState()
  const { res, client, server } = await accept(new AccountLink(state, { ASN_LINK_TOKEN_SECRET: SECRET }), inner())
  assert.equal(res.status, 101)
  assert.equal(res.webSocket, client)
  assert.equal(res.headers.get('sec-websocket-protocol'), PROTO)
  assert.deepEqual(state.sockets, [server])
  assert.equal(server.attachment.tenant, TENANT)
  assert.equal(server.attachment.node, NODE)
  assert.equal(server.attachment.connExp - now() <= 1800 && server.attachment.connExp - now() > 1790, true)
  assert.deepEqual(state.alarms, [server.attachment.connExp * 1000])
})

test('#6210 物件不信沒有內部標頭或標頭不合規的請求', async () => {
  for (const headers of [{}, inner({ 'x-asn-link-tenant': 'a b' }), inner({ 'x-asn-link-node': '' }), inner({ 'x-asn-link-exp': 'abc' })]) {
    const state = fakeState()
    const res = await new AccountLink(state, {}).fetch(new Request(ENTRY + '/link', { headers: { upgrade: 'websocket', ...headers } }))
    assert.equal(res.status, 401, JSON.stringify(headers))
    assert.deepEqual(state.sockets, [])
  }
})

test('#6210 續期：新憑證同帳號同節點、到期更晚才延長，連線不斷並回確認；其餘訊息一律不處理', async () => {
  const exp0 = now() + 60
  const ws = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: exp0, connExp: now() + 100 })
  const state = fakeState([ws])
  const link = new AccountLink(state, { ASN_LINK_TOKEN_SECRET: SECRET })
  await link.webSocketMessage(ws, JSON.stringify({ t: 'hello' }))
  await link.webSocketMessage(ws, 'not json')
  await link.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: sign({ exp: exp0 + 30 }) }))
  assert.deepEqual(ws.closes, [])
  assert.equal(ws.attachment.tokenExp, exp0 + 30)
  assert.equal(ws.attachment.connExp - now() > 1790, true)
  assert.deepEqual(ws.sent.map((m) => JSON.parse(m).t), ['renewed'])
  assert.deepEqual(state.alarms, [ws.attachment.connExp * 1000])
})

test('#6210 續期失敗一律斷線且不說原因：錯的憑證、別的帳號、別的節點、沒有更晚、過期、太大', async () => {
  const exp0 = now() + 60
  const bad = {
    簽章錯: JSON.stringify({ t: 'renew', token: sign({ exp: exp0 + 30 }, { secret: 'q'.repeat(40) }) }),
    別的帳號: JSON.stringify({ t: 'renew', token: sign({ exp: exp0 + 30, asn_tenant: 'other' }) }),
    別的節點: JSON.stringify({ t: 'renew', token: sign({ exp: exp0 + 30, asn_node: 'other' }) }),
    沒有更晚: JSON.stringify({ t: 'renew', token: sign({ exp: exp0 }) }),
    已過期: JSON.stringify({ t: 'renew', token: sign({ iat: now() - 200, exp: now() - 100 }) }),
    沒帶憑證: JSON.stringify({ t: 'renew' }),
  }
  for (const [name, message] of Object.entries(bad)) {
    const ws = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: exp0, connExp: now() + 100 })
    await new AccountLink(fakeState([ws]), { ASN_LINK_TOKEN_SECRET: SECRET }).webSocketMessage(ws, message)
    assert.deepEqual(ws.closes, [[4401, 'unauthorized']], name)
    assert.equal(ws.attachment.tokenExp, exp0, name)
  }
  const big = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: exp0, connExp: now() + 100 })
  await new AccountLink(fakeState([big]), { ASN_LINK_TOKEN_SECRET: SECRET }).webSocketMessage(big, 'a'.repeat(5000))
  assert.deepEqual(big.closes, [[1009, 'too large']])
})

test('#6210 到期未續就斷線：連線到期後來訊息、或鬧鐘響時都關掉，沒到期的留著並排下一個鬧鐘', async () => {
  const expired = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: now() - 10, connExp: now() - 1 })
  const alive = fakeSocket({ tenant: TENANT, node: 'wrk3c3', tokenExp: now() + 60, connExp: now() + 500 })
  const state = fakeState([expired, alive])
  const link = new AccountLink(state, { ASN_LINK_TOKEN_SECRET: SECRET })
  await link.alarm()
  assert.deepEqual(expired.closes, [[4401, 'expired']])
  assert.deepEqual(alive.closes, [])
  assert.deepEqual(state.alarms, [alive.attachment.connExp * 1000])
  const late = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: now() - 10, connExp: now() - 1 })
  await link.webSocketMessage(late, JSON.stringify({ t: 'renew', token: sign({ exp: now() + 90 }) }))
  assert.deepEqual(late.closes, [[4401, 'expired']])
  assert.deepEqual(late.sent, [])
})

test('#6210 關閉已斷開的連線時不拋例外（鬧鐘與續期共用的安靜關閉）', async () => {
  const dead = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: 1, connExp: 1 })
  dead.close = () => {
    throw new Error('already closed')
  }
  await assert.doesNotReject(new AccountLink(fakeState([dead]), {}).alarm())
})
