import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker, { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { createLinkCore } from '../../ui/lib/link/link-core.mjs'
import {
  LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_TTL_SECONDS, LINK_INTERNAL_URL_ENV, pushLink, revokeLink,
} from '../../../supabase/functions/_shared/link_internal.ts'
import { accept, fakeSocket, fakeState, inner, NODE, now, PROTO, SECRET, sign, TENANT } from '../../../supabase/test/_link_object.mjs'

const URL_INTERNAL = 'https://relay.myasn.app/link/internal'
const INTERNAL = 'link-internal-test-'.padEnd(40, 'i')
const OTHER = 'wrk3c3'
const FRAME = { v: 1, t: 'msg', seq: 7, body: '內文只經過、不留下' }

function world(overrides = {}) {
  const names = []
  const objects = new Map()
  const env = {
    ASN_LINK_ENABLED: '1',
    ASN_LINK_TOKEN_SECRET: SECRET,
    [LINK_INTERNAL_SECRET_ENV]: INTERNAL,
    ASN_LINK: {
      idFromName: (name) => {
        names.push(name)
        return name
      },
      get: (id) => {
        if (!objects.has(id)) objects.set(id, { state: fakeState() })
        return { fetch: (req) => new AccountLink(objects.get(id).state, env).fetch(req) }
      },
    },
    ...overrides,
  }
  const backend = {
    env: (k) => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: URL_INTERNAL })[k],
    now: Date.now,
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
  }
  const stateOf = (tenant) => {
    env.ASN_LINK.get(tenant)
    return objects.get(tenant).state
  }
  return { env, names, backend, stateOf, object: (tenant) => new AccountLink(stateOf(tenant), env) }
}

const connect = async (w, { tenant = TENANT, node = NODE, iat = now() } = {}) => {
  const r = await accept(w.object(tenant), inner({ 'x-asn-link-tenant': tenant, 'x-asn-link-node': node, 'x-asn-link-iat': String(iat) }))
  return { status: r.res.status, server: r.server }
}

const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
function credential(body, claims = {}, { secret = INTERNAL, alg = 'HS256' } = {}) {
  const iat = now()
  const bh = crypto.createHash('sha256').update(body).digest('base64url')
  const text = b64u({ alg, typ: 'JWT' }) + '.' + b64u({ asn_scope: 'link-internal', asn_tenant: TENANT, iat, exp: iat + 30, bh, ...claims })
  return text + '.' + crypto.createHmac('sha256', secret).update(text).digest('base64url')
}
const post = (body, authorization, method = 'POST') =>
  new Request(URL_INTERNAL, { method, headers: authorization === undefined ? {} : { authorization }, ...(method === 'POST' ? { body } : {}) })

async function withLogs(fn) {
  const lines = []
  const saved = { ...console }
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = (...a) => lines.push(a.map(String).join(' '))
  try {
    return { value: await fn(), lines }
  } finally {
    Object.assign(console, saved)
  }
}

test('#6212 旗標關或沒設內部機密：回 404，不轉去後台；沒設內部機密時連物件都不碰', async () => {
  const body = JSON.stringify({ v: 1, op: 'revoke' })
  const realFetch = globalThis.fetch
  globalThis.fetch = () => assert.fail('不該轉去後台')
  try {
    for (const overrides of [{ ASN_LINK_ENABLED: undefined }, { ASN_LINK_ENABLED: 'true' }, { [LINK_INTERNAL_SECRET_ENV]: undefined }, { [LINK_INTERNAL_SECRET_ENV]: '' }]) {
      const w = world(overrides)
      const res = await worker.fetch(post(body, `Bearer ${credential(body)}`), w.env)
      assert.equal(res.status, 404, JSON.stringify(overrides))
      assert.deepEqual(w.names, 'ASN_LINK_ENABLED' in overrides ? [TENANT] : [], JSON.stringify(overrides))
    }
  } finally {
    globalThis.fetch = realFetch
  }
})

test('#6212 內部憑證不過：沒帶、格式錯、簽章錯、拿連線憑證來用、過期、效期太長、內文被換掉、不是 POST，一律同一個空的 401，不碰物件', async () => {
  const body = JSON.stringify({ v: 1, op: 'revoke' })
  const cases = {
    沒帶: [body, undefined],
    不是憑證格式: [body, 'Basic abc'],
    亂打: [body, 'Bearer a.b.c'],
    簽章錯: [body, `Bearer ${credential(body, {}, { secret: 'x'.repeat(40) })}`],
    拿連線那把機密簽: [body, `Bearer ${credential(body, {}, { secret: SECRET })}`],
    演算法不對: [body, `Bearer ${credential(body, {}, { alg: 'none' })}`],
    拿連線憑證來用: [body, `Bearer ${sign()}`],
    用途不對: [body, `Bearer ${credential(body, { asn_scope: 'link' })}`],
    過期: [body, `Bearer ${credential(body, { iat: now() - 90, exp: now() - 60 })}`],
    效期太長: [body, `Bearer ${credential(body, { exp: now() + 61 })}`],
    帳號不合規: [body, `Bearer ${credential(body, { asn_tenant: 'a/b' })}`],
    內文被換掉: [JSON.stringify({ v: 1, op: 'revoke', node: OTHER }), `Bearer ${credential(body)}`],
    沒綁內文: [body, `Bearer ${credential(body, { bh: undefined })}`],
    不是POST: ['', `Bearer ${credential('')}`, 'GET'],
    沒有內文的PUT: ['', `Bearer ${credential('')}`, 'PUT'],
  }
  const seen = new Set()
  for (const [name, args] of Object.entries(cases)) {
    const w = world()
    const res = await worker.fetch(post(...args), w.env)
    assert.equal(res.status, 401, name)
    seen.add((await res.text()) + '|' + [...res.headers].map(([k, v]) => k + v).join(','))
    assert.deepEqual(w.names, [], name)
  }
  assert.equal(seen.size, 1)
})

test('#6212 物件名取自內部憑證的帳號；內文過大回 413、內容不合規回 400，都不影響既有連線', async () => {
  const w = world()
  const { server } = await connect(w)
  const send = async (command) => {
    const body = typeof command === 'string' ? command : JSON.stringify(command)
    return (await worker.fetch(post(body, `Bearer ${credential(body)}`), w.env)).status
  }
  assert.equal(await send('{"v":1,"op":"push","pad":"' + 'a'.repeat(256 * 1024) + '"}'), 413)
  assert.deepEqual(w.names, [])
  const bad = [
    'not json', '[]', 'null', { op: 'revoke' }, { v: 2, op: 'revoke' }, { v: 1, op: 'drop' }, { v: 1, op: 'revoke', node: '' }, { v: 1, op: 'revoke', node: null }, { v: 1, op: 'revoke', node: 'a b' },
    { v: 1, op: 'push', nodes: [], frame: FRAME }, { v: 1, op: 'push', nodes: NODE, frame: FRAME }, { v: 1, op: 'push', nodes: [1], frame: FRAME },
    { v: 1, op: 'push', nodes: Array(201).fill(NODE), frame: FRAME }, { v: 1, op: 'push', nodes: [NODE] }, { v: 1, op: 'push', nodes: [NODE], frame: [] }, { v: 1, op: 'push', nodes: [NODE], frame: { t: 'msg' } },
  ]
  for (const command of bad) assert.equal(await send(command), 400, JSON.stringify(command))
  assert.deepEqual([...new Set(w.names)], [TENANT])
  assert.deepEqual([server.closes, server.sent], [[], []])
  assert.equal(await send({ v: 1, op: 'push', nodes: Array(200).fill(NODE), frame: FRAME }), 200)
  assert.equal(server.sent.length, 1)
})

test('#6212 請求的內文、標頭、網址另外帶了別的帳號，一律不看，只認憑證裡的帳號', async () => {
  const w = world()
  const mine = await connect(w)
  const theirs = await connect(w, { tenant: 'other' })
  const seen = w.names.length
  const body = JSON.stringify({ v: 1, op: 'revoke', node: NODE, tenant: 'other', asn_tenant: 'other', tenant_id: 'other' })
  const req = new Request(`${URL_INTERNAL}?tenant=other&asn_tenant=other`, {
    method: 'POST', body, headers: { authorization: `Bearer ${credential(body)}`, 'x-asn-link-tenant': 'other' },
  })
  assert.deepEqual(await (await worker.fetch(req, w.env)).json(), { ok: true, closed: 1 })
  assert.deepEqual(w.names.slice(seen), [TENANT])
  assert.deepEqual([mine.server.closes.length, theirs.server.closes.length], [1, 0])
})

test('#6212 推送：框原樣只到指定節點、只到這個帳號的連線，回送達數；核心收得下；物件不存、不記內文', async () => {
  const w = world()
  const mine = await connect(w)
  const other = await connect(w, { node: OTHER })
  const elsewhere = await connect(w, { tenant: 'tenant-2' })
  const { value, lines } = await withLogs(() => pushLink(w.backend, TENANT, [NODE, 'not-online'], FRAME))
  assert.equal(value, 1)
  assert.deepEqual(mine.server.sent, [JSON.stringify(FRAME)])
  assert.deepEqual([other.server.sent, elsewhere.server.sent], [[], []])
  assert.equal(JSON.stringify([...w.stateOf(TENANT).saved], (k, v) => (v instanceof Map ? [...v] : v)).includes('內文'), false)
  assert.equal(JSON.stringify(mine.server.attachment).includes('內文'), false)
  assert.deepEqual(lines, [])
  const core = createLinkCore({ cursor: 6 })
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 0 })
  assert.deepEqual(core.handle({ t: 'frame', now: 1, frame: JSON.parse(mine.server.sent[0]) }), [{ t: 'deliver', seq: 7, frame: FRAME }])
})

test('#6212 推送不算已到期、已被取代、送不出去的連線', async () => {
  const w = world()
  const old = await connect(w)
  const fresh = await connect(w)
  const broken = await connect(w, { node: OTHER })
  broken.server.send = () => {
    throw new TypeError('closed')
  }
  w.stateOf(TENANT).sockets.push(fakeSocket({ tenant: TENANT, node: 'late', conn: 'x', tokenExp: 1, connExp: now() - 1 }))
  const before = old.server.sent.length
  assert.equal(await pushLink(w.backend, TENANT, [NODE, OTHER, 'late'], FRAME), 1)
  assert.equal(old.server.sent.length, before)
  assert.equal(fresh.server.sent.length, 1)
})

test('#6212 撤銷一個節點：它的連線立刻關、別的節點與別的帳號不動、之後不再收到推送', async () => {
  const w = world()
  const target = await connect(w)
  const other = await connect(w, { node: OTHER })
  const elsewhere = await connect(w, { tenant: 'tenant-2' })
  assert.equal(await revokeLink(w.backend, TENANT, NODE), 1)
  assert.deepEqual(target.server.closes, [[4401, 'unauthorized']])
  assert.deepEqual([other.server.closes, elsewhere.server.closes], [[], []])
  assert.equal(await pushLink(w.backend, TENANT, [NODE, OTHER], FRAME), 1)
  assert.deepEqual(target.server.sent, [])
})

test('#6212 撤銷整個帳號：底下每條連線都關，別的帳號不動', async () => {
  const w = world()
  const all = [await connect(w), await connect(w, { node: OTHER })]
  const elsewhere = await connect(w, { tenant: 'tenant-2' })
  assert.equal(await revokeLink(w.backend, TENANT), 2)
  for (const c of all) assert.deepEqual(c.server.closes, [[4401, 'unauthorized']])
  assert.deepEqual(elsewhere.server.closes, [])
})

test('#6212 撤銷後拿撤銷前簽的憑證重連被拒（休眠醒來也一樣），撤銷後重新簽的才連得上；別的節點不受影響', async () => {
  for (const node of [NODE, undefined, 'constructor']) {
    const w = world()
    const name = node ?? NODE
    assert.equal(await revokeLink(w.backend, TENANT, node), 0)
    assert.equal((await connect(w, { node: name, iat: now() })).status, 401, String(node))
    assert.equal((await connect(w, { node: name, iat: now() - 60 })).status, 401, String(node))
    assert.equal((await connect(w, { node: name, iat: now() + 10 })).status, 101, String(node))
    assert.equal((await connect(w, { node: OTHER, iat: now() })).status, node === undefined ? 401 : 101, String(node))
  }
})

test('#6212 升級時把憑證的簽發時間帶給物件：真的憑證走完整路徑，撤銷後同一張被拒、用戶端自帶的標頭無效', async () => {
  const w = world()
  const token = sign()
  const first = await accept({ fetch: (req) => worker.fetch(new Request('https://relay.myasn.app/link', { headers: req.headers }), w.env) }, { 'sec-websocket-protocol': `${PROTO}, ${token}` })
  assert.equal(first.res.status, 101)
  await revokeLink(w.backend, TENANT, NODE)
  const res = await worker.fetch(new Request('https://relay.myasn.app/link', {
    headers: { upgrade: 'websocket', 'sec-websocket-protocol': `${PROTO}, ${token}`, 'x-asn-link-iat': String(now() + 50) },
  }), w.env)
  assert.equal(res.status, 401)
  assert.equal(await res.text(), '')
})

test('#6212 撤銷紀錄留到撤銷前簽的憑證全部過期才清掉，鬧鐘會排、會清；連線都關了也排', async () => {
  const w = world()
  const state = w.stateOf(TENANT)
  await revokeLink(w.backend, TENANT, NODE)
  const [at] = [...state.saved.get('revoked').values()]
  assert.ok(state.alarms.at(-1) >= (now() + 180) * 1000)
  state.saved.set('revoked', new Map([[NODE, at], ['old', now() - 400]]))
  await w.object(TENANT).alarm()
  assert.deepEqual([...state.saved.get('revoked').keys()], [NODE])
  state.saved.set('revoked', new Map([['old', now() - 400]]))
  await w.object(TENANT).alarm()
  assert.equal(state.saved.has('revoked'), false)
})

test('#6212 續期正在驗憑證時被撤銷：連線不會被續回來', async () => {
  const w = world()
  const { server } = await connect(w)
  const link = w.object(TENANT)
  const renewing = link.webSocketMessage(server, JSON.stringify({ t: 'renew', token: sign({ exp: now() + 100 }) }))
  await link.revoke(NODE, now())
  await renewing
  assert.deepEqual(link.connections(), [])
  assert.deepEqual(server.sent, [])
  assert.deepEqual(server.closes, [[4401, 'unauthorized']])
})

test('#6940 同一個撤銷再來一次：撤銷之後才簽的憑證連上或續期的那條不關，更早的與看不出簽發時間的照關；新的撤銷照樣全關', async () => {
  for (const node of [NODE, undefined]) {
    const w = world()
    const again = JSON.stringify({ v: 1, op: 'revoke', node })
    const auth = `Bearer ${credential(again)}`
    const send = async (authorization = auth) => (await (await worker.fetch(post(again, authorization), w.env)).json()).closed
    const before = await connect(w)
    assert.equal(await send(), 1)
    assert.deepEqual(before.server.closes, [[4401, 'unauthorized']])
    const back = await connect(w, { iat: now() + 10 })
    assert.equal(back.status, 101)
    const unknown = fakeSocket({ tenant: TENANT, node: NODE, conn: 'x', tokenExp: now() + 60, connExp: now() + 900 })
    w.stateOf(TENANT).sockets.push(unknown)
    assert.equal(await send(), 1)
    assert.deepEqual([back.server.closes, unknown.closes.length], [[], 1])
    assert.equal(await send(`Bearer ${credential(again, { iat: now() + 20, exp: now() + 50 })}`), 1)
    assert.deepEqual(back.server.closes, [[4401, 'unauthorized']])
  }

  const w = world()
  const { server } = await connect(w)
  await w.object(TENANT).webSocketMessage(server, JSON.stringify({ t: 'renew', token: sign({ iat: now() + 20, exp: now() + 100 }) }))
  assert.equal(server.attachment.tokenIat >= now() + 18, true)
  assert.equal(await revokeLink(w.backend, TENANT, NODE), 0)
  assert.deepEqual(server.closes, [])
})

test('#6212 後台呼叫：沒設機密或網址、沒有帳號、沒有對象就安靜略過，不連線、不記錄', async () => {
  const full = { [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: URL_INTERNAL }
  const deps = (vars) => ({ env: (k) => vars[k], now: Date.now, fetch: () => assert.fail('不該連線') })
  const { value, lines } = await withLogs(async () => [
    await revokeLink(deps({}), TENANT, NODE),
    await revokeLink(deps({ ...full, [LINK_INTERNAL_URL_ENV]: '' }), TENANT, NODE),
    await revokeLink(deps({ ...full, [LINK_INTERNAL_SECRET_ENV]: '' }), TENANT, NODE),
    await revokeLink(deps(full), null, NODE),
    await pushLink(deps({}), TENANT, [NODE], FRAME),
    await pushLink(deps(full), TENANT, [], FRAME),
  ])
  assert.deepEqual(value, [0, 0, 0, 0, 0, 0])
  assert.deepEqual(lines, [])
})

test('#6212 後台呼叫失敗只記固定詞彙、不拋例外：內文、憑證、機密、節點、網址、對方回應都不進記錄', async () => {
  const cases = [
    [async () => { throw new TypeError(`connect ${URL_INTERNAL} ${FRAME.body}`) }, 'link_internal push unreachable'],
    [async () => { throw new DOMException('x', 'TimeoutError') }, 'link_internal push timeout'],
    [async () => new Response(FRAME.body, { status: 401 }), 'link_internal push rejected 401'],
    [async () => new Response('not json', { status: 200 }), 'link_internal push unreachable'],
  ]
  for (const [fetch, line] of cases) {
    const w = world()
    const { value, lines } = await withLogs(() => pushLink({ ...w.backend, fetch }, TENANT, [NODE], FRAME))
    assert.equal(value, 0)
    assert.deepEqual(lines, [line])
  }
})

test('#6212 內部憑證：效期不超過一分鐘、綁內文、有逾時、不跟著轉址走', async () => {
  const w = world()
  let sent
  await pushLink({ ...w.backend, fetch: async (url, init) => { sent = { url, init }; return Response.json({ ok: true, delivered: 3 }) } }, TENANT, [NODE], FRAME)
  assert.equal(sent.url, URL_INTERNAL)
  assert.equal(sent.init.redirect, 'manual')
  assert.ok(sent.init.signal instanceof AbortSignal)
  const claims = JSON.parse(Buffer.from(sent.init.headers.authorization.split('.')[1], 'base64url').toString('utf8'))
  assert.deepEqual(Object.keys(claims).sort(), ['asn_scope', 'asn_tenant', 'bh', 'exp', 'iat'])
  assert.equal(claims.exp - claims.iat, LINK_INTERNAL_TTL_SECONDS)
  assert.ok(LINK_INTERNAL_TTL_SECONDS <= 60)
  assert.equal(claims.bh, crypto.createHash('sha256').update(sent.init.body).digest('base64url'))
})
