import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker, { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { handleLinkToken, LINK_SECRET_ENV, linkEnabled } from '../../../supabase/functions/_shared/link_token.ts'

const PREVIOUS_ENV = 'ASN_LINK_TOKEN_SECRET_PREVIOUS'
const OLD = 'link-rotate-old-' + 'o'.repeat(32)
const NEW = 'link-rotate-new-' + 'n'.repeat(32)
const OTHER = 'link-rotate-other-' + 'x'.repeat(32)
const ME = { id: 'wrk9b2', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8' }
const OPEN = { take: () => true }
const now = () => Math.floor(Date.now() / 1000)
const envOf = m => k => m[k]

async function issue(edgeEnv) {
  const res = await handleLinkToken({ env: envOf(edgeEnv), now: Date.now, limiter: OPEN }, ME, false)
  assert.equal(res.status, 200)
  return (await res.json()).token
}

const hmac = (secret, token) => crypto.createHmac('sha256', secret).update(token.split('.').slice(0, 2).join('.')).digest('base64url')

function forge(secret, claims = {}) {
  const iat = now()
  const b64u = v => Buffer.from(JSON.stringify(v)).toString('base64url')
  const head = b64u({ alg: 'HS256', typ: 'JWT' })
  const body = b64u({ asn_scope: 'link', asn_tenant: ME.tenant_id, asn_node: ME.id, iat, exp: iat + 60, ...claims })
  const sig = crypto.createHmac('sha256', secret).update(head + '.' + body).digest('base64url')
  return `${head}.${body}.${sig}`
}

function workerEnv(secrets) {
  const seen = []
  const env = {
    ASN_LINK_ENABLED: '1',
    ASN_LINK: { idFromName: n => n, get: id => ({ fetch: async () => { seen.push(id); return new Response(null, { status: 204 }) } }) },
    ...secrets,
  }
  return { env, seen }
}

async function upgrade(secrets, token) {
  const { env, seen } = workerEnv(secrets)
  const res = await worker.fetch(new Request('https://relay.myasn.app/link', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': `asn-link.v1, ${token}` } }), env)
  return { status: res.status, body: await res.text(), seen }
}

function socket(tokenExp) {
  return {
    attachment: { tenant: ME.tenant_id, node: ME.id, tokenExp, connExp: now() + 100 },
    closes: [],
    sent: [],
    serializeAttachment(v) { this.attachment = v },
    deserializeAttachment() { return this.attachment },
    close(code, reason) { this.closes.push([code, reason]) },
    send(text) { this.sent.push(text) },
  }
}

async function renew(secrets, token) {
  const ws = socket(now() + 10)
  const state = { getWebSockets: () => [ws], storage: { setAlarm: async () => {} } }
  await new AccountLink(state, secrets).webSocketMessage(ws, JSON.stringify({ t: 'renew', token }))
  return { closes: ws.closes, sent: ws.sent.map(m => JSON.parse(m).t) }
}

const ROTATING = { [LINK_SECRET_ENV]: NEW, [PREVIOUS_ENV]: OLD }

test('#6794 換機密期間：舊機密簽的憑證，Worker 換上新機密並留著舊的時，升級與續期都收', async () => {
  const oldToken = await issue({ [LINK_SECRET_ENV]: OLD })
  assert.deepEqual(await upgrade(ROTATING, oldToken), { status: 204, body: '', seen: [ME.tenant_id] })
  assert.deepEqual(await renew(ROTATING, oldToken), { closes: [], sent: ['renewed'] })
})

test('#6794 換機密期間：新機密簽的憑證照收', async () => {
  const newToken = await issue({ [LINK_SECRET_ENV]: NEW })
  assert.equal((await upgrade(ROTATING, newToken)).status, 204)
  assert.deepEqual(await renew(ROTATING, newToken), { closes: [], sent: ['renewed'] })
})

test('#6794 沒設舊機密（或設成空字串）時跟原本一樣只認一把：舊機密簽的不收，新的收', async () => {
  const oldToken = await issue({ [LINK_SECRET_ENV]: OLD })
  const newToken = await issue({ [LINK_SECRET_ENV]: NEW })
  for (const secrets of [{ [LINK_SECRET_ENV]: NEW }, { [LINK_SECRET_ENV]: NEW, [PREVIOUS_ENV]: '' }]) {
    assert.deepEqual(await upgrade(secrets, oldToken), { status: 401, body: '', seen: [] })
    assert.deepEqual(await renew(secrets, oldToken), { closes: [[4401, 'unauthorized']], sent: [] })
    assert.equal((await upgrade(secrets, newToken)).status, 204)
  }
})

test('#6794 只有舊機密、沒有新機密時不放行：升級回 503，續期斷線', async () => {
  const oldToken = await issue({ [LINK_SECRET_ENV]: OLD })
  const onlyPrevious = { [PREVIOUS_ENV]: OLD }
  assert.deepEqual(await upgrade(onlyPrevious, oldToken), { status: 503, body: 'Service Unavailable', seen: [] })
  assert.deepEqual(await renew(onlyPrevious, oldToken), { closes: [[4401, 'unauthorized']], sent: [] })
})

test('#6794 兩把都收不放寬其他檢查：第三把機密、用途不對、過期、效期太長一律同一個空的 401', async () => {
  const cases = [
    forge(OTHER),
    forge(OLD, { asn_scope: 'presence' }),
    forge(OLD, { iat: now() - 200, exp: now() - 100 }),
    forge(OLD, { exp: now() + 1800 }),
  ]
  for (const token of cases) assert.deepEqual(await upgrade(ROTATING, token), { status: 401, body: '', seen: [] })
  for (const token of cases) assert.deepEqual((await renew(ROTATING, token)).closes, [[4401, 'unauthorized']])
})

test('#6794 簽發只用新機密：後台同時設了舊機密也不拿來簽；只設舊機密等於沒開', async () => {
  const token = await issue({ [LINK_SECRET_ENV]: NEW, [PREVIOUS_ENV]: OLD })
  assert.equal(token.split('.')[2], hmac(NEW, token))
  assert.notEqual(token.split('.')[2], hmac(OLD, token))
  assert.equal(linkEnabled(envOf({ [PREVIOUS_ENV]: OLD })), false)
  const res = await handleLinkToken({ env: envOf({ [PREVIOUS_ENV]: OLD }), now: Date.now, limiter: OPEN }, ME, false)
  assert.equal(res.status, 404)
})

test('#6794 照文件的順序走完一輪：先換 Worker、再換後台、最後拿掉舊的，每一步現拿的憑證都連得上', async () => {
  const steps = [
    { edge: { [LINK_SECRET_ENV]: OLD }, worker: { [LINK_SECRET_ENV]: OLD } },
    { edge: { [LINK_SECRET_ENV]: OLD }, worker: ROTATING },
    { edge: { [LINK_SECRET_ENV]: NEW }, worker: ROTATING },
    { edge: { [LINK_SECRET_ENV]: NEW }, worker: { [LINK_SECRET_ENV]: NEW } },
  ]
  for (const [i, step] of steps.entries()) {
    assert.equal((await upgrade(step.worker, await issue(step.edge))).status, 204, `第 ${i} 步`)
  }
  const leftover = await issue({ [LINK_SECRET_ENV]: OLD })
  assert.equal((await upgrade({ [LINK_SECRET_ENV]: NEW }, leftover)).status, 401)
})
