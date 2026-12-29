import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker, { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { handleLinkToken, LINK_SECRET_ENV } from '../../../supabase/functions/_shared/link_token.ts'
import { accept, fakeState, inner, NODE, now, onPlatform, opening, PROTO, SECRET, sign, TENANT } from '../../../supabase/test/_link_object.mjs'

const OLD = 'link-once-old-'.padEnd(40, 'o')
const OTHER = 'wrk3c3'
const REFUSED = [[4401, 'unauthorized']]

function world(secrets = { [LINK_SECRET_ENV]: SECRET }) {
  const state = fakeState()
  const names = []
  const env = { ASN_LINK_ENABLED: '1', ...secrets }
  let object = new AccountLink(state, env)
  env.ASN_LINK = { idFromName: (name) => { names.push(name); return name }, get: () => ({ fetch: (req) => object.fetch(req) }) }
  return {
    state, env, names,
    object: () => object,
    sleep: () => { object = new AccountLink(state, env) },
    offer: (token, extra) => worker.fetch(opening({ 'sec-websocket-protocol': `${PROTO}, ${token}`, ...extra }), env),
    connect(token, extra) { return accept({ fetch: () => this.offer(token, extra) }) },
    renew: (ws, token) => object.webSocketMessage(ws, JSON.stringify({ t: 'renew', token })),
  }
}

function slowly(w) {
  for (const name of ['get', 'put', 'delete']) {
    const op = w.state.storage[name]
    w.state.storage[name] = async (...args) => {
      await new Promise((done) => setTimeout(done, 20))
      return op(...args)
    }
  }
  return w
}

const issue = async (secret = SECRET) => {
  const deps = { env: (k) => ({ [LINK_SECRET_ENV]: secret, ASN_LINK_INTERNAL_SECRET: 'i'.repeat(40), ASN_LINK_INTERNAL_URL: 'https://relay.example.test/link/internal' })[k], now: Date.now, limiter: { take: () => true }, rpc: async () => ({ data: true, error: null }) }
  return (await (await handleLinkToken(deps, { id: NODE, tenant_id: TENANT }, false)).json()).token
}
const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
const shape = (res) => [res.status, res.body, [...res.headers].join('|')]
const usedOf = (state) => state.saved.get('used') ?? new Map()

function signText(payload) {
  const text = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url') + '.' + Buffer.from(payload).toString('base64url')
  return `${text}.${crypto.createHmac('sha256', SECRET).update(text).digest('base64url')}`
}

test('#6939 後台每次簽的憑證帶不同的編號，就算同一秒簽也不同', async () => {
  const ids = (await Promise.all(Array.from({ length: 20 }, () => issue()))).map((token) => claimsOf(token).jti)
  for (const id of ids) assert.match(id, /^[0-9a-f-]{36}$/)
  assert.equal(new Set(ids).size, 20)
})

test('#6939 同一張憑證只能連一次：第二次回跟其他失敗相同的空 401，已連上的那條不動；物件休眠醒來也記得；重新領的連得上', async () => {
  const w = world()
  const token = await issue()
  const first = await w.connect(token)
  assert.equal(first.res.status, 101)
  const wrong = await w.connect(sign({}, { secret: 'y'.repeat(40) }))
  for (const wake of [() => {}, w.sleep]) {
    wake()
    const again = await w.connect(token)
    assert.deepEqual(shape(again.res), shape(wrong.res))
    assert.deepEqual([again.server, first.server.closes, first.server.sent], [undefined, [], []])
    assert.deepEqual(w.object().connections().map((c) => c.ws), [first.server])
  }
  assert.equal((await w.connect(await issue())).res.status, 101)
})

test('#6939 用戶端自己帶編號標頭沒有用，只認憑證裡的', async () => {
  const w = world()
  const token = await issue()
  assert.equal((await w.connect(token)).res.status, 101)
  assert.equal((await w.connect(token, { 'x-asn-link-jti': 'fresh', 'x-asn-link-exp': String(now() + 100) })).res.status, 401)
})

test('#6939 連線用過的不能再拿來續期，續期用過的不能再拿來連線或續期', async () => {
  const w = world()
  const { server } = await w.connect(sign())
  const other = sign({ asn_node: OTHER, exp: now() + 90 })
  const second = await w.connect(other)
  second.server.serializeAttachment({ ...second.server.attachment, tokenExp: now() + 10 })
  await w.renew(second.server, other)
  assert.deepEqual([second.server.closes, second.server.sent, second.server.attachment.connExp], [REFUSED, [], 0])

  const next = sign({ exp: now() + 100 })
  await w.renew(server, next)
  assert.deepEqual([server.closes, server.sent.map((m) => JSON.parse(m).t)], [[], ['renewed']])
  assert.equal((await w.connect(next)).res.status, 401)
  assert.deepEqual(server.closes, [])
  server.serializeAttachment({ ...server.attachment, tokenExp: now() + 10 })
  await w.renew(server, next)
  assert.deepEqual(server.closes, REFUSED)
})

test('#6939 同一張憑證同時來兩次，不管是連線還是續期，只有一個成功', async () => {
  const w = slowly(world())
  const token = await issue()
  await onPlatform(async (pairs) => {
    const all = await Promise.all(Array.from({ length: 5 }, () => w.offer(token)))
    assert.deepEqual(all.map((r) => r.status).sort(), [101, 401, 401, 401, 401])
    assert.equal(pairs.length, 1)
    assert.deepEqual(pairs[0].server.closes, [])
  })

  const mixed = slowly(world())
  const { server } = await mixed.connect(sign({ asn_node: NODE }))
  const both = sign({ exp: now() + 100 })
  await onPlatform(async () => {
    const [res] = await Promise.all([mixed.offer(both), mixed.renew(server, both)])
    const renewed = server.sent.some((m) => JSON.parse(m).t === 'renewed')
    assert.equal(Number(res.status === 101) + Number(renewed), 1)
  })
})

test('#6939 不同的憑證同時來、又碰上鬧鐘在清，每一張都記得住，之後都不能再用', async () => {
  const w = slowly(world())
  const tokens = [NODE, OTHER, 'n3', 'n4'].map((node) => sign({ asn_node: node }))
  await onPlatform(async () => {
    const [a, b, , c, d] = await Promise.all([w.offer(tokens[0]), w.offer(tokens[1]), new Promise((done) => setTimeout(done, 10)).then(() => w.object().alarm()), w.offer(tokens[2]), w.offer(tokens[3])])
    assert.deepEqual([a, b, c, d].map((r) => r.status), [101, 101, 101, 101])
  })
  assert.deepEqual([...usedOf(w.state).keys()].sort(), tokens.map((t) => claimsOf(t).jti).sort())
  for (const token of tokens) assert.equal((await w.connect(token)).res.status, 401)
})

test('#6939 還沒記下編號之前不接連線；記不下來就不接', async () => {
  const w = world()
  const order = []
  const { put } = w.state.storage
  w.state.storage.put = async (key, value) => {
    await new Promise((done) => setTimeout(done, 5))
    order.push(key)
    return put(key, value)
  }
  const take = w.state.acceptWebSocket.bind(w.state)
  w.state.acceptWebSocket = (ws) => { order.push('accept'); take(ws) }
  assert.equal((await w.connect(await issue())).res.status, 101)
  assert.deepEqual(order, ['used', 'accept'])
  w.state.storage.put = async () => { throw new Error('storage') }
  await assert.rejects(w.connect(await issue()))
  assert.equal(w.state.sockets.length, 1)
  w.state.storage.put = put
  assert.equal((await w.connect(await issue())).res.status, 101)
})

test('#6939 正在記編號時被撤銷：記完也不接這條連線', async () => {
  const w = world()
  const token = await issue()
  const put = w.state.storage.put
  w.state.storage.put = async (key, value) => {
    await put(key, value)
    if (key === 'used') await put('revoked', new Map([[NODE, now() + 5]]))
  }
  const { res, server } = await w.connect(token)
  assert.deepEqual([res.status, server], [401, undefined])
  assert.equal(usedOf(w.state).size, 1)
})

test('#6939 物件只存編號與到期；過期的由現有的鬧鐘清掉，不為它多排鬧鐘；時鐘差一點也不會提早忘記', async () => {
  const w = world()
  const token = await issue()
  const { server } = await w.connect(token)
  const { jti, exp } = claimsOf(token)
  assert.deepEqual([...w.state.saved].map(([k, v]) => [k, [...v]]), [['used', [[jti, exp]]]])
  assert.deepEqual([...new Set(w.state.alarms)], [server.attachment.connExp * 1000])
  w.state.saved.set('used', new Map([[jti, exp], ['just-expired', now() - 30], ['old', now() - 61]]))
  await w.object().alarm()
  assert.deepEqual([...usedOf(w.state).keys()], [jti, 'just-expired'])
  w.state.saved.set('used', new Map([['old', now() - 61]]))
  await w.object().alarm()
  assert.equal(w.state.saved.has('used'), false)
  const late = await accept(w.object(), inner({ 'x-asn-link-exp': String(now() - 61) }))
  assert.equal(late.res.status, 401, '編號已經清掉的那種過期憑證，物件自己也不收')
})

test('#6939 記到上限時拒絕而不是放行或忘掉舊的：同一個空 401、連著的不受影響、只記一行固定字串；有過期的就自己騰出位子', async () => {
  const w = world()
  const { server } = await w.connect(await issue())
  const full = new Map(Array.from({ length: 1000 }, (_, i) => [`j${i}`, now() + 60]))
  w.state.saved.set('used', full)
  const lines = []
  const { warn } = console
  console.warn = (...a) => lines.push(a.join(' '))
  try {
    const refused = await w.connect(await issue())
    assert.deepEqual([refused.res.status, refused.res.body], [401, null])
    assert.deepEqual([server.closes, usedOf(w.state).size, usedOf(w.state).has('j0')], [[], 1000, true])
    assert.deepEqual(lines, ['link used_full'])
  } finally {
    console.warn = warn
  }
  full.set('j0', now() - 61)
  w.state.saved.set('used', full)
  assert.equal((await w.connect(await issue())).res.status, 101)
  assert.deepEqual([usedOf(w.state).size, usedOf(w.state).has('j0')], [1000, false])
})

test('#6939 沒帶編號、或宣告欄位型別不對的憑證：連線一律同一個空的 401 且不碰物件，續期一律斷線', async () => {
  const iat = now()
  const good = { asn_scope: 'link', asn_tenant: TENANT, asn_node: NODE, jti: 'j1', iat, exp: iat + 60 }
  const text = (over) => signText(JSON.stringify({ ...good, ...over }))
  const cases = {
    沒帶編號: text({ jti: undefined }), 編號是空字串: text({ jti: '' }), 編號是數字: text({ jti: 7 }), 編號是陣列: text({ jti: ['j1'] }), 編號是null: text({ jti: null }), 編號太長: text({ jti: 'j'.repeat(65) }),
    帳號是數字: text({ asn_tenant: 7 }), 帳號是陣列: text({ asn_tenant: [TENANT] }), 帳號是true: text({ asn_tenant: true }), 節點是數字: text({ asn_node: 7 }), 節點是陣列: text({ asn_node: [NODE] }), 節點是null: text({ asn_node: null }),
    用途是陣列: text({ asn_scope: ['link'] }), 簽發時間是字串: text({ iat: String(iat) }), 到期是字串: text({ exp: String(iat + 60) }), 到期是null: text({ exp: null }),
    到期大到無限: signText(JSON.stringify(good).replace(/"exp":\d+/, '"exp":1e999')), 時間都是無限: signText(JSON.stringify(good).replace(/"(iat|exp)":\d+/g, '"$1":1e999')),
    內容是陣列: signText('[]'), 內容是null: signText('null'),
  }
  assert.equal((await world().connect(text())).res.status, 101)
  const seen = new Set()
  for (const [name, token] of Object.entries(cases)) {
    const w = world()
    const { res } = await w.connect(token)
    assert.equal(res.status, 401, name)
    seen.add(JSON.stringify(shape(res)))
    assert.deepEqual([w.names, w.state.saved.size], [[], 0], name)
    const { server } = await w.connect(sign())
    server.serializeAttachment({ ...server.attachment, tokenExp: 1 })
    await w.renew(server, token)
    assert.deepEqual(server.closes, REFUSED, name)
  }
  assert.equal(seen.size, 1)
  const { res } = await accept(world().object(), inner({ 'x-asn-link-jti': '' }))
  assert.equal(res.status, 401)
})

test('#6939 換機密期間照樣只能用一次：新舊兩把簽的都一樣，中途拿掉舊機密也不會讓用過的又能用', async () => {
  const w = world({ [LINK_SECRET_ENV]: SECRET, ASN_LINK_TOKEN_SECRET_PREVIOUS: OLD })
  const tokens = [await issue(OLD), await issue(SECRET)]
  for (const token of tokens) assert.equal((await w.connect(token)).res.status, 101)
  for (const token of tokens) assert.equal((await w.connect(token)).res.status, 401)
  delete w.env.ASN_LINK_TOKEN_SECRET_PREVIOUS
  for (const token of tokens) assert.equal((await w.connect(token)).res.status, 401)
  assert.equal((await w.connect(await issue(SECRET))).res.status, 101)
})
