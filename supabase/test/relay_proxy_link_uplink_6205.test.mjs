import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, fakeSocket, fakeState, inner, NODE, now, PROTO, SECRET, sign, TENANT } from './_link_object.mjs'
import { UPLINK, uplinkEnv, uplinkRequest, UPSTREAM } from './_uplink_call.mjs'
import { LINK_HTTPS_ONLY_ACTIONS, LINK_UPLINK_HEADER, LINK_UPLINK_SECRET_ENV, serveRelay } from '../functions/_shared/link_uplink.ts'
import { DEVICE_CODE_ACTIONS } from '../functions/_shared/device_code.ts'
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from '../functions/_shared/web_session.ts'
import { linkKeyTag } from '../functions/_shared/link_token.ts'
import { LINK_INTERNAL_SCOPE, LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'

const WORKER_ENV = { ASN_LINK_ENABLED: '1', ASN_LINK_UPLINK_ENABLED: '1', ...uplinkEnv }
const TAG = 'ab'.repeat(16)
const SECRET_LINE = '這句是內文-7c1e'
const KEYED = inner({ 'x-asn-link-key': TAG })
const again = (extra) => ({ ...KEYED, 'x-asn-link-jti': crypto.randomUUID(), ...extra })
const req = (id, extra = {}) => JSON.stringify({ v: 1, t: 'req', id, a: 'send', b: { body: SECRET_LINE }, ...extra })
const ok = b => Response.json(b)
const got = ws => ws.sent.map(x => JSON.parse(x))
const claimsOf = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))

function stubFetch(t, answer) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = (url, init) => { calls.push({ url: String(url), init }); return answer(calls.length, init) }
  t.after(() => { globalThis.fetch = real })
  return calls
}

async function linked(env = WORKER_ENV, headers = KEYED) {
  const state = fakeState()
  const object = new AccountLink(state, env)
  return { state, object, ws: (await accept(object, headers)).server }
}

test('#6205 旗標沒開、值不是 1、或沒設機密：上行框照舊當作看不懂，不呼叫後台、不回應、附掛資料一個欄位都不多；太長照舊斷線', async t => {
  const calls = stubFetch(t, () => ok({}))
  for (const over of [{ ASN_LINK_UPLINK_ENABLED: undefined }, { ASN_LINK_UPLINK_ENABLED: 'true' }, { ASN_LINK_UPLINK_SECRET: '' }]) {
    const { object, ws } = await linked({ ...WORKER_ENV, ...over })
    assert.deepEqual(Object.keys(ws.attachment).sort(), ['conn', 'connExp', 'node', 'tenant', 'tokenExp', 'tokenIat'])
    await object.webSocketMessage(ws, req('r1'))
    assert.deepEqual([ws.sent, ws.closes], [[], []])
    await object.webSocketMessage(ws, req('r2', { b: { body: 'x'.repeat(3000) } }))
    assert.deepEqual(ws.closes, [[1009, 'too large']])
  }
  assert.equal(calls.length, 0)
})

test('#6205 後台旗標沒開：帶著上行憑證來的請求照一般請求走，不看憑證、不查資料庫', async () => {
  const seen = []
  const r = new Request('https://x.test/?action=whoami', { method: 'POST', headers: { [LINK_UPLINK_HEADER]: 'a.b.c' }, body: '{}' })
  await serveRelay({ env: () => undefined, now: Date.now, rpc: () => assert.fail('不該查資料庫') }, r, async (req, link) => { seen.push([req === r, link]); return ok({}) })
  assert.deepEqual(seen, [[true, null]])
})

test('#6205 開著時：一個請求一個回應，對應編號、狀態與內文；憑證只帶連線自己的帳號與節點、短效、綁內文；連線不收框裡自報的身分', async t => {
  const calls = stubFetch(t, () => ok({ id: 'm1' }))
  const { object, ws } = await linked()
  await object.webSocketMessage(ws, req('r1', { s: 'j.w.t', asn_node: 'other', node: 'other', o: 'https://evil.test', ua: 'x' }))
  assert.deepEqual(got(ws), [{ v: 1, t: 'res', id: 'r1', ok: true, status: 200, b: { id: 'm1' } }])
  const [{ url, init }] = calls
  assert.equal(url, `${UPSTREAM}?action=send`)
  assert.equal(init.redirect, 'manual')
  assert.deepEqual(Object.keys(init.headers).sort(), ['content-type', LINK_UPLINK_HEADER])
  const c = claimsOf(init.headers[LINK_UPLINK_HEADER])
  assert.deepEqual([c.asn_scope, c.asn_tenant, c.asn_node, c.asn_key, c.exp - c.iat], ['link-uplink', TENANT, NODE, TAG, 30])
  assert.equal(c.bh, crypto.createHash('sha256').update(init.body).digest('base64url'))
  assert.deepEqual(JSON.parse(new TextDecoder().decode(init.body)), { v: 1, a: 'send', b: { body: SECRET_LINE }, s: 'j.w.t' })
})

test('#6205 真的常駐層送出去的請求，跟資料庫那邊兩個入口對照用的請求一字不差，真的後台驗得過：設備與網頁各一', async t => {
  const calls = stubFetch(t, () => ok({}))
  const web = inner({ origin: 'https://web.test', 'user-agent': 'UA' })
  for (const [headers, conn] of [[KEYED, { key: TAG }], [web, { origin: 'https://web.test', agent: 'UA' }]]) {
    const { object, ws } = await linked(WORKER_ENV, headers)
    const call = { a: 'read_sync', q: { x: '1' }, b: { marks: [] }, s: 'j.w.t', d: 'device-0123456789abcdef' }
    await object.webSocketMessage(ws, JSON.stringify({ v: 1, t: 'req', id: 'r1', ...call }))
    const { url, init } = calls.at(-1)
    const want = uplinkRequest(conn, call)
    const sent = new Request(url, init)
    assert.deepEqual([sent.url, sent.method, [...sent.headers.keys()]], [want.url, want.method, [...want.headers.keys()]])
    const passed = []
    const seenBy = req => serveRelay({ env: k => uplinkEnv[k], now: Date.now, rpc: async fn => ({ data: fn === 'asn_relay_auth_link' ? [ME] : true, error: null }) }, req, async (r, link) => { passed.push([r.method, r.url, [...r.headers], await r.text(), link]); return ok({}) })
    const text = r => r.clone().text()
    assert.equal(await text(sent), await text(want))
    const { iat: _a, exp: _b, jti: _i, ...mine } = claimsOf(sent.headers.get(LINK_UPLINK_HEADER))
    const { iat: _c, exp: _d, jti: _j, ...theirs } = claimsOf(want.headers.get(LINK_UPLINK_HEADER))
    assert.deepEqual(mine, theirs)
    assert.deepEqual([(await seenBy(sent)).status, (await seenBy(want)).status], [200, 200])
    assert.deepEqual(passed[0], passed[1])
  }
})

test('#6205 金鑰標記只取自驗過的連線憑證，外面自己帶的標頭會被蓋掉；網頁連線才記來源與瀏覽器', async () => {
  const seen = []
  const env = { ...WORKER_ENV, ASN_LINK: { idFromName: n => n, get: () => ({ fetch: r => { seen.push(r.headers.get('x-asn-link-key')); return new Response(null) } }) } }
  const up = token => worker.fetch(new Request('https://relay.myasn.app/link', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': `${PROTO}, ${token}`, 'x-asn-link-key': 'f'.repeat(32) } }), env)
  await up(sign())
  await up(sign({ asn_key: 'nope' }))
  await up(sign({ asn_key: TAG }))
  assert.deepEqual(seen, ['', '', TAG])
  const web = await linked(WORKER_ENV, inner({ origin: 'https://web.test', 'user-agent': 'UA' }))
  const pc = await linked(WORKER_ENV, { ...KEYED, origin: 'https://web.test', 'user-agent': 'UA' })
  assert.deepEqual([web.ws.attachment.origin, web.ws.attachment.agent, web.ws.attachment.key], ['https://web.test', 'UA', undefined])
  assert.deepEqual([pc.ws.attachment.origin, pc.ws.attachment.agent, pc.ws.attachment.key], [undefined, undefined, TAG])
})

test('#6205 續期換成新憑證的金鑰標記，等驗證時累計的次數不倒退', async () => {
  const { object, ws } = await linked()
  const next = 'cd'.repeat(16)
  const renewing = object.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: sign({ asn_key: next, exp: now() + 100 }) }))
  ws.serializeAttachment({ ...ws.deserializeAttachment(), up: [1, 7] })
  await renewing
  assert.deepEqual([ws.attachment.key, ws.attachment.up], [next, [1, 7]])
})

test('#6205 後台回錯：狀態與內文照帶，另有 err；回的不是 JSON、連不上、回應太大，都由物件回失敗', async t => {
  const answers = [
    () => Response.json({ error: 'web_forbidden' }, { status: 403 }), () => Response.json({ error: 'bad', missing: ['x'] }, { status: 400 }),
    () => new Response('<html>'), () => Promise.reject(new TypeError('x')), () => ok({ x: 'y'.repeat(1100 * 1024) }),
  ]
  stubFetch(t, n => answers[n - 1]())
  const { object, ws } = await linked()
  for (let i = 0; i < answers.length; i += 1) await object.webSocketMessage(ws, req('r' + i))
  assert.deepEqual(got(ws).map(f => [f.ok, f.status, f.err]), [
    [false, 403, 'web_forbidden'], [false, 400, 'bad'], [false, 502, 'unreachable'], [false, 502, 'unreachable'], [false, 502, 'response_too_large'],
  ])
  assert.deepEqual(got(ws)[1].b, { error: 'bad', missing: ['x'] })
  assert.deepEqual([ws.closes, object.inflight.size], [[], 0])
})

test('#6205 逾時由物件回失敗；計時器用完就收掉，不讓物件醒著', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  const calls = stubFetch(t, (_, init) => new Promise((_ok, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))))
  const { object, ws } = await linked()
  const waiting = object.webSocketMessage(ws, req('r1'))
  while (!calls.length) await new Promise(r => setImmediate(r))
  t.mock.timers.tick(14_999)
  assert.deepEqual(ws.sent, [])
  t.mock.timers.tick(1)
  await waiting
  assert.deepEqual(got(ws).map(f => [f.id, f.ok, f.status, f.err]), [['r1', false, 504, 'timeout']])
  assert.equal(cleared.mock.callCount(), 1)
  assert.equal(object.inflight.size, 0)
})

function gate(t) {
  const waiting = []
  const calls = stubFetch(t, () => new Promise(done => waiting.push(() => done(ok({ done: true })))))
  const settle = async n => { while (waiting.length < n) await new Promise(r => setImmediate(r)) }
  return { calls, settle, release: () => { for (const go of waiting.splice(0)) go() } }
}

test('#6205 同時在途：每條連線 16 個、整個帳號 64 個，超過就回忙碌；做完就放開；同一個編號還在途就不再送一次', async t => {
  const { calls, settle, release } = gate(t)
  const state = fakeState()
  const object = new AccountLink(state, WORKER_ENV)
  const sockets = []
  for (let i = 0; i < 5; i += 1) sockets.push((await accept(object, again({ 'x-asn-link-node': 'n' + i }))).server)
  const jobs = []
  const fill = ws => { for (let i = 0; i < 16; i += 1) jobs.push(object.webSocketMessage(ws, req('r' + i))) }
  const refused = ws => got(ws).map(f => [f.id, f.status, f.err])
  fill(sockets[0])
  await settle(16)
  await object.webSocketMessage(sockets[0], req('r3'))
  assert.deepEqual([refused(sockets[0]), calls.length], [[], 16], '同編號還在途：不再送、也不回')
  await object.webSocketMessage(sockets[0], req('r99'))
  assert.deepEqual([refused(sockets[0]), calls.length], [[['r99', 429, 'busy']], 16], '別的連線還空著，這條自己滿了')
  sockets.slice(1, 4).forEach(fill)
  await settle(64)
  await object.webSocketMessage(sockets[4], req('r1'))
  assert.deepEqual([refused(sockets[4]), calls.length], [[['r1', 429, 'busy']], 64], '整個帳號滿了')
  release()
  await Promise.all(jobs)
  assert.equal(object.inflight.size, 0)
  const later = object.webSocketMessage(sockets[4], req('r2'))
  await settle(1)
  release()
  await later
  assert.equal(got(sockets[4]).at(-1).ok, true)
})

test('#6205 每分鐘上限 240：存在連線附掛資料，休眠醒來、同一個節點重連都接著算，下一分鐘重來', async t => {
  const calls = stubFetch(t, () => ok({}))
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
  const { state, object, ws } = await linked(WORKER_ENV, { ...KEYED, 'x-asn-link-iat': '1800000000', 'x-asn-link-exp': '1800000060' })
  for (let i = 0; i < 239; i += 1) await object.webSocketMessage(ws, req('r' + i))
  await new AccountLink(state, WORKER_ENV).webSocketMessage(ws, req('last'))
  await new AccountLink(state, WORKER_ENV).webSocketMessage(ws, req('over'))
  assert.deepEqual([got(ws).at(-2).ok, got(ws).at(-1).err, got(ws).at(-1).status], [true, 'rate_limited', 429])
  const next = (await accept(object, again({ 'x-asn-link-iat': '1800000001', 'x-asn-link-exp': '1800000061' }))).server
  await object.webSocketMessage(next, req('r1'))
  assert.equal(got(next).at(-1).err, 'rate_limited')
  t.mock.timers.tick(60_000)
  await object.webSocketMessage(next, req('r2'))
  assert.equal(got(next).at(-1).ok, true)
  assert.equal(calls.length, 241)
})

test('#6205 大小與格式：整包超過 256KB 回 too_large、超過 1MB 才斷線；不是上行的長訊息照舊斷線；編號不對不理、動作名不對回 400，都不呼叫後台', async t => {
  const calls = stubFetch(t, () => ok({}))
  const shell = new TextEncoder().encode(JSON.stringify({ v: 1, a: 'send', b: { body: '' } })).length
  const { object, ws } = await linked()
  await object.webSocketMessage(ws, req('fits', { b: { body: 'x'.repeat(256 * 1024 - shell) } }))
  assert.deepEqual([got(ws)[0].ok, calls.length], [true, 1])
  await object.webSocketMessage(ws, req('big', { b: { body: 'x'.repeat(256 * 1024 - shell + 1) } }))
  await object.webSocketMessage(ws, req('wide', { b: { body: '字'.repeat(90 * 1024) } }))
  assert.deepEqual(got(ws).slice(1).map(f => [f.id, f.status, f.err]), [['big', 413, 'too_large'], ['wide', 413, 'too_large']])
  for (const id of [undefined, 1, '', 'a b', 'x'.repeat(65)]) await object.webSocketMessage(ws, req(id))
  assert.equal(ws.sent.length, 3)
  for (const a of [undefined, 'send&x=1', '../x', 'A', 'x'.repeat(65)]) await object.webSocketMessage(ws, req('r1', { a }))
  assert.deepEqual(got(ws).slice(3).map(f => [f.status, f.err]), Array(5).fill([400, 'bad_request']))
  await object.webSocketMessage(ws, req('v2', { v: 2 }))
  assert.equal(ws.sent.length, 8)
  assert.deepEqual([calls.length, ws.closes], [1, []])
  await object.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: 'x'.repeat(3000) }))
  assert.deepEqual(ws.closes, [[1009, 'too large']])
  const huge = await linked()
  await huge.object.webSocketMessage(huge.ws, req('r1', { b: 'x'.repeat(1024 * 1024) }))
  assert.deepEqual(huge.ws.closes, [[1009, 'too large']])
})

test('#6205 等後台時連線斷了、被撤銷或被取代：回應不送出去、名額放開、不丟例外；撤銷後再來的請求不處理', async t => {
  const { calls, settle, release } = gate(t)
  const { object, ws } = await linked()
  const first = object.webSocketMessage(ws, req('r1'))
  await settle(1)
  await object.revoke(NODE, now())
  release()
  await first
  assert.deepEqual([ws.sent, object.inflight.size], [[], 0])
  await object.webSocketMessage(ws, req('r2'))
  assert.equal(calls.length, 1)
  const gone = await linked()
  gone.ws.send = () => { throw new Error('closed') }
  const job = gone.object.webSocketMessage(gone.ws, req('r1'))
  await settle(1)
  gone.object.webSocketClose(gone.ws, 1006)
  release()
  await job
  assert.equal(gone.object.inflight.size, 0)
})

test('#6205 內文與登入憑證不記錄、不存：成功、失敗、逾時、過大都一樣', async t => {
  const lines = []
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, k, (...a) => lines.push(a.join(' ')))
  stubFetch(t, n => n === 1 ? ok({ body: SECRET_LINE }) : Promise.reject(new Error(SECRET_LINE)))
  const { state, object, ws } = await linked()
  for (const [i, extra] of [{}, {}, { b: SECRET_LINE.repeat(20_000) }].entries()) await object.webSocketMessage(ws, req('r' + i, { s: 'login.jwt.token', ...extra }))
  assert.equal(ws.sent.length, 3)
  const kept = JSON.stringify([lines, ws.attachment, [...state.saved]])
  assert.ok(!kept.includes(SECRET_LINE) && !kept.includes('login.jwt.token'))
})

const body = JSON.stringify({ v: 1, a: 'whoami' })
const bh = text => crypto.createHash('sha256').update(text).digest('base64url')
const good = (claims = {}) => sign({ asn_scope: 'link-uplink', asn_key: TAG, jti: crypto.randomUUID(), bh: bh(body), exp: now() + 30, ...claims }, { secret: UPLINK })
const ME = { id: NODE, bell_topic: 'b', role: 'member', tenant_id: TENANT }

async function backend(token, { method = 'POST', text = body, rows = [ME], once = { data: true, error: null } } = {}) {
  const rpcs = [], passed = []
  const deps = { env: k => k === LINK_UPLINK_SECRET_ENV ? UPLINK : undefined, now: Date.now, rpc: async (fn, args) => { rpcs.push([fn, args]); return fn === 'asn_relay_link_uplink_once' ? once : { data: rows, error: rows ? null : 'x' } } }
  const res = await serveRelay(deps, new Request('https://x.test/?action=whoami', { method, headers: { [LINK_UPLINK_HEADER]: token }, body: method === 'POST' ? text : undefined }),
    async (req, link) => { passed.push([req, link]); return ok({ fine: true }) })
  return { status: res.status, body: await res.json(), rpcs, passed }
}

test('#6205 後台只收自己那一種憑證：別種用途、別把機密、過期、效期太長、內文被換、少欄位、不是 POST，一律同一個 401，不查資料庫', async () => {
  const other = { ...JSON.parse(body), a: 'inbox' }
  const bad = {
    連線憑證的用途: [good({ asn_scope: 'link' })], 下行內部憑證的用途: [good({ asn_scope: LINK_INTERNAL_SCOPE })], 忙閒的用途: [good({ asn_scope: 'presence' })],
    連線憑證那把機密: [sign({ asn_scope: 'link-uplink', asn_key: TAG, bh: bh(body), exp: now() + 30 })],
    過期: [good({ iat: now() - 40, exp: now() - 1 })], 效期太長: [good({ exp: now() + 61 })], 未來簽的: [good({ iat: now() + 100, exp: now() + 130 })],
    內文被換: [good(), { text: JSON.stringify(other) }], 沒綁內文: [good({ bh: undefined })], 沒帶編號: [good({ jti: undefined })], 編號不是字串: [good({ jti: 7 })], 編號太長: [good({ jti: 'x'.repeat(65) })], 沒有節點: [good({ asn_node: undefined })], 節點格式不對: [good({ asn_node: 'a/b' })],
    金鑰標記格式不對: [good({ asn_key: 'x' })], 不是POST: [good(), { method: 'GET' }], 不是憑證: ['abc'], 演算法不對: [sign({ asn_scope: 'link-uplink', bh: bh(body), exp: now() + 30 }, { secret: UPLINK, alg: 'none' })],
  }
  for (const [name, [token, opts]] of Object.entries(bad)) {
    const r = await backend(token, opts)
    assert.deepEqual([r.status, r.body, r.rpcs, r.passed], [401, { error: 'unauthorized' }, [], []], name)
  }
  const fine = await backend(good())
  assert.equal(fine.status, 200)
  assert.deepEqual(fine.rpcs, [['asn_relay_auth_link', { p_node: NODE, p_tenant: TENANT, p_key_tag: TAG }]])
  assert.deepEqual(fine.passed[0][1], { node: NODE, tenant: TENANT, me: ME })
  assert.deepEqual([(await backend(good(), { rows: [] })).status, (await backend(good(), { rows: null })).status], [401, 500])
})

test('#6940 不能重送的動作先記下編號才分派：記過的回 409、記不下來回 500，都不分派；能安全重送的不多查一次', async () => {
  const run = (call, once) => { const text = JSON.stringify({ v: 1, ...call }); return backend(good({ bh: bh(text), jti: 'call-1', exp: 4102444800, iat: 4102444770 }), { text, once }) }
  const realNow = Date.now
  Date.now = () => 4102444771000
  try {
    const first = await run({ a: 'send', b: { body: 'x' } })
    assert.deepEqual(first.rpcs[1], ['asn_relay_link_uplink_once', { p_jti: 'call-1', p_exp: 4102444800 }])
    assert.deepEqual([first.status, first.passed.length], [200, 1])
    const again = await run({ a: 'send', b: { body: 'x' } }, { data: false, error: null })
    assert.deepEqual([again.status, again.body, again.passed], [409, { error: 'duplicate_call' }, []])
    for (const once of [{ data: null, error: 'x' }, { data: null, error: null }]) {
      const r = await run({ a: 'send', b: { body: 'x' } }, once)
      assert.deepEqual([r.status, r.body, r.passed], [500, { error: 'internal' }, []])
    }
    for (const call of [{ a: 'whoami' }, { a: 'ack', b: { ids: [] } }, { a: 'send', b: { body: 'x', client_id: 'k' } }]) assert.deepEqual((await run(call, { data: false, error: null })).rpcs.map(([fn]) => fn), ['asn_relay_auth_link'], call.a)
  } finally {
    Date.now = realNow
  }
})

test('#6940 常駐層每次送後台都用新的編號，同一秒送同一句也不同', async t => {
  const calls = stubFetch(t, () => ok({}))
  const { object, ws } = await linked()
  for (const id of ['r1', 'r2', 'r3']) await object.webSocketMessage(ws, req(id))
  const ids = calls.map(c => claimsOf(c.init.headers[LINK_UPLINK_HEADER]).jti)
  assert.equal(new Set(ids).size, 3)
  for (const id of ids) assert.match(id, /^[0-9a-f-]{36}$/)
})

test('#6205 轉成的請求只帶該帶的標頭：設備連線不帶來源與網頁設備，簽章照框裡的；動作名蓋不掉；沒有內文就是讀取', async () => {
  const send = async (call, claims = {}) => { const text = JSON.stringify({ v: 1, ...call }); return (await backend(good({ bh: bh(text), ...claims }), { text })).passed[0][0] }
  const extra = { s: 'j.w.t', d: 'device-0123456789abcdef', o: 'https://web.test', ua: 'UA' }
  const pc = await send({ a: 'read_sync', q: { action: 'leave', node: 'x' }, b: { marks: [] }, ...extra })
  assert.deepEqual([...pc.headers.keys()].sort(), ['authorization', 'content-type', 'x-asn-entry-host', 'x-asn-user'])
  assert.deepEqual([pc.method, new URL(pc.url).searchParams.getAll('action'), await pc.json()], ['POST', ['read_sync'], { marks: [] }])
  const web = await send({ a: 'list', ...extra }, { asn_key: undefined })
  assert.deepEqual([web.method, web.headers.get('origin'), web.headers.get('x-asn-web'), web.headers.get('user-agent'), web.headers.get('x-asn-user')], ['GET', 'https://web.test', extra.d, 'UA', 'Bearer j.w.t'])
})

test('#6205 發憑證、換金鑰、看連線來源、回音檔、會關掉自己這條連線的動作只走 HTTPS：不查資料庫、不進派發', async () => {
  for (const a of LINK_HTTPS_ONLY_ACTIONS) {
    const text = JSON.stringify({ v: 1, a, b: {} })
    const r = await backend(good({ bh: bh(text) }), { text })
    assert.deepEqual([r.status, r.body, r.rpcs, r.passed], [403, { error: 'https_only' }, [], []], a)
  }
})

test('#6205 守門：名字像發憑證、換金鑰、邀請登記的動作，沒列只走 HTTPS 就紅；用到連線來源的動作也要列；清單裡沒有不存在的動作', () => {
  const FINE = new Set(['group_create', 'room_create', 'term_req_create', 'perm_req_create', 'group_invite_create', 'acct_share_create', 'partner_claim', 'acct_login_alert'])
  const all = [...WEB_ALLOWED_ACTIONS, ...WEB_DENIED_ACTIONS]
  const risky = all.filter(a => /token|login|register|reissue|rotate|claim|^invite$|code_(start|poll|approve|peek)|_create$|channel_invite/.test(a) && !/^push_/.test(a))
  assert.deepEqual(risky.filter(a => !FINE.has(a) && !LINK_HTTPS_ONLY_ACTIONS.has(a)), [])
  assert.deepEqual([...LINK_HTTPS_ONLY_ACTIONS].filter(a => !all.includes(a)), [])
  assert.deepEqual([...DEVICE_CODE_ACTIONS].filter(a => !LINK_HTTPS_ONLY_ACTIONS.has(a)), [])
  const src = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  assert.equal(src.match(/\bclientIp\(/g).length, 5, '多一處用連線來源的動作，要一起列進只走 HTTPS')
  assert.equal(src.match(/headers\.get\("x-relay-key"\)/g).length, 2, '多一處直接讀節點金鑰，要確認連線入口也走得到')
})

test('#6205 連線憑證只在上行開著時多帶金鑰標記，同一把金鑰標記相同、看不出金鑰雜湊', async () => {
  const { handleLinkToken, LINK_SECRET_ENV } = await import('../functions/_shared/link_token.ts')
  const mint = async (on, key_hash) => claimsOf((await (await handleLinkToken({ env: k => ({ [LINK_SECRET_ENV]: SECRET, [LINK_INTERNAL_SECRET_ENV]: 'i'.repeat(40), [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal', ...(on ? { [LINK_UPLINK_SECRET_ENV]: UPLINK } : {}) })[k], now: Date.now, limiter: { take: () => true }, rpc: async fn => ({ data: fn === 'asn_relay_link_account' ? true : { current: true }, error: null }) },
    { id: NODE, tenant_id: TENANT, key_hash }, false)).json()).token)
  assert.deepEqual(Object.keys(await mint(false, 'h1')).sort(), ['asn_node', 'asn_scope', 'asn_tenant', 'exp', 'iat', 'jti'])
  const [a, b, c] = [await mint(true, 'h1'), await mint(true, 'h1'), await mint(true, 'h2')]
  assert.equal(a.asn_key, await linkKeyTag('h1'))
  assert.equal(a.asn_key, b.asn_key)
  assert.notEqual(a.asn_key, c.asn_key)
  assert.match(a.asn_key, /^[0-9a-f]{32}$/)
  assert.ok(!('asn_key' in await mint(true, '')))
})

test('#6205 物件附掛資料放得進平台的 2048 位元組上限', async () => {
  const { ws } = await linked(WORKER_ENV, inner({ 'x-asn-link-node': 'n'.repeat(64), origin: 'https://' + 'o'.repeat(500), 'user-agent': 'u'.repeat(900) }))
  assert.ok(JSON.stringify(ws.attachment).length < 1024)
  assert.ok(fakeSocket(ws.attachment))
})
