import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV, pushLink, revokeLinks } from '../../../supabase/functions/_shared/link_internal.ts'
import { handleLinkToken, LINK_WEB_ENV } from '../../../supabase/functions/_shared/link_token.ts'
import { serveRelay } from '../../../supabase/functions/_shared/link_uplink.ts'
import { LINK_VERSION_NOTES, makeLink } from '../../ui/lib/link/link-core.mjs'
import { LINK_RENEW_MS } from '../../ui/lib/link/link-line.mjs'
import { BELL_MAX_FAILURES } from '../../ui/lib/web/web-bell.mjs'
import { accept, deliver, fakeState, opening } from '../../../supabase/test/_link_object.mjs'
import { during, linkWorld, ME, settle, spin, until } from '../helpers/web-link-rig.mjs'
import { FLAGS, OWN_TRAFFIC } from '../helpers/web-uplink-rig.mjs'

const INTERNAL = 'internal-test-secret-'.padEnd(40, 'i')
const PHONE = 'phn7a1'
const claimsOf = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))

async function stack({ flags = {}, worker: over = {} } = {}) {
  const world = linkWorld({ env: { ...FLAGS, [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal', ...flags } })
  Object.assign(world, { linked: [], once: new Set(), servers: [] })
  const state = fakeState()
  const env = { ASN_LINK_ENABLED: '1', ASN_LINK_UPLINK_ENABLED: '1', ...FLAGS, [LINK_INTERNAL_SECRET_ENV]: INTERNAL, ...over }
  const object = new AccountLink(state, env)
  env.ASN_LINK = { idFromName: n => n, get: () => ({ fetch: req => object.fetch(req) }) }
  const envOf = k => world.env[k]
  const rpc = async (fn, args) => {
    if (fn === 'asn_relay_link_key_until') return { data: { current: true }, error: null }
    if (fn === 'asn_relay_link_account') return { data: true, error: null }
    if (fn !== 'asn_relay_link_uplink_once') return { data: [], error: null }
    const fresh = !world.once.has(args.p_jti)
    world.once.add(args.p_jti)
    return { data: fresh, error: null }
  }
  const real = globalThis.fetch
  globalThis.fetch = (url, init) => serveRelay({ env: envOf, now: Date.now, rpc }, new Request(url, init), async req => {
    const body = req.method === 'POST' ? await req.clone().text() : undefined
    return world.answer(req.url, { method: req.method, headers: Object.fromEntries(req.headers), ...(body === undefined ? {} : { body }) }, world.linked)
  })
  const linkDeps = { env: envOf, now: Date.now, fetch: (url, init) => worker.fetch(new Request(url, init), env) }
  const live = () => state.sockets.filter(s => s.closes.length === 0)
  const wire = s => async () => {
    const headers = { 'sec-websocket-protocol': s.protocols.join(', '), origin: 'https://web.example.test', 'user-agent': 'UA' }
    const { res, server } = await accept({ fetch: () => worker.fetch(opening(headers), env) })
    if (res.status !== 101) { s.drop(1006); return res.status }
    world.servers.push(server)
    server.send = text => { server.sent.push(text); s.push(text) }
    server.close = (code, reason) => { server.closes.push([code, reason]); if (!s.closed) s.drop(code) }
    s.send = text => { s.sent.push(JSON.parse(text)); void during(async () => { if (await deliver(state, object, server, text) === 'auto') s.push(state.autoResponse.response) }) }
    s.onopen?.()
    return 101
  }
  const device = async (node, { iatShift = 0 } = {}) => {
    const res = await handleLinkToken({ env: envOf, now: () => Date.now() + iatShift, limiter: { take: () => true }, rpc }, { id: node, tenant_id: ME.tenant_id, key_hash: 'k'.repeat(64) }, false)
    const { token } = await res.json()
    return { token, ...(await accept({ fetch: () => worker.fetch(opening({ 'sec-websocket-protocol': `asn-link.v1, ${token}` }), env) })) }
  }
  const end = world.end
  world.end = () => { globalThis.fetch = real; end() }
  const connect = async (n = world.sockets.length - 1) => { const got = await wire(world.sockets[n])(); await settle(); return got }
  const tab = world.tab()
  await settle()
  const ways = () => ({ https: world.calls.filter(a => !OWN_TRAFFIC.includes(a)), link: world.linked.filter(a => !OWN_TRAFFIC.includes(a)) })
  return { world, state, object, env, tab, connect, device, live, linkDeps, ways }
}

const run = (name, opts, fn) => test(name, async () => {
  const s = await stack(opts)
  try { await fn(s) } finally { s.world.end() }
})
const send = (tab, body = '嗨') => tab.host.invoke('relay_send', { payload: { to_node: 'wrk9b2', body, expects_reply: false } })
const pins = tab => tab.host.invoke('auth_chat_pins_set', { pins: { pins: ['a'], unpinned: [], rev: 1 } })

run('#6187 整疊：旗標全關時網頁不開連線、不送上行，請求全部走 HTTPS', { flags: Object.fromEntries(Object.keys(FLAGS).map(k => [k, undefined])) }, async ({ world, tab, ways }) => {
  await send(tab)
  await pins(tab)
  assert.deepEqual([world.sockets.length, world.calls.includes('link_token'), tab.services.link.uplink()], [0, false, null])
  assert.deepEqual(ways(), { https: ['send', 'account_chat_pins'], link: [] })
})

run('#6187 整疊：只接受一次的憑證、續期、上行編號合在一起：續期後照送上行，每個不能安全重送的請求一個編號，下行照收', {}, async s => {
  const { world, tab, connect, live, linkDeps, ways } = s
  assert.equal(await connect(), 101)
  await send(tab)
  await pins(tab)
  assert.deepEqual([ways(), world.once.size], [{ https: [], link: ['send', 'account_chat_pins'] }, 1])
  world.tokenShift = 1000
  await tab.time.pass(LINK_RENEW_MS)
  await settle()
  const ids = world.issued.map(t => claimsOf(t).jti)
  assert.deepEqual([world.issued.length, new Set(ids).size, world.sockets.length], [2, 2, 1])
  assert.equal(world.servers[0].sent.some(t => JSON.parse(t).t === 'renewed'), true)
  await pins(tab)
  assert.deepEqual([ways().https, world.once.size], [[], 2])
  const heard = tab.rings.length
  assert.equal(await pushLink(linkDeps, ME.tenant_id, [ME.id], { v: 1, t: 'bell', kind: 'mail' }), 1)
  await settle()
  assert.deepEqual([tab.rings.length, live().length], [heard + 1, 1])
  const reused = await accept({ fetch: () => worker.fetch(opening({ 'sec-websocket-protocol': `asn-link.v1, ${world.issued[1]}` }), s.env) })
  assert.equal(reused.res.status, 401)
})

run('#6187 整疊：被取代後按重新連線，換新憑證連回來，上行接著走連線；另一條被取代、不是被登出', {}, async s => {
  const { world, tab, connect, device, live } = s
  await connect()
  world.tokenShift = 1000
  const other = await device(ME.id, { iatShift: 500 })
  await settle()
  assert.deepEqual([other.res.status, world.servers[0].closes, tab.notice], [101, [[4409, 'replaced']], 'link_replaced'])
  await pins(tab)
  assert.deepEqual(s.ways(), { https: ['account_chat_pins'], link: [] })
  tab.press()
  await settle()
  assert.equal(await connect(), 101)
  assert.deepEqual([tab.notice, other.server.closes, live().length], ['', [[4409, 'replaced']], 1])
  await pins(tab)
  assert.deepEqual(s.ways(), { https: ['account_chat_pins'], link: ['account_chat_pins'] })
})

run('#6187 整疊：全部登出只關網頁那條、不當成被取代；手機那條照常，之後手機自己換連線也不動到網頁', {}, async s => {
  const { world, tab, connect, device, linkDeps } = s
  await connect()
  const phone = await device(PHONE)
  assert.equal(phone.res.status, 101)
  world.env[LINK_WEB_ENV] = undefined
  assert.deepEqual(await revokeLinks(linkDeps, ME.tenant_id, [ME.id]), [1])
  await settle()
  assert.deepEqual([world.servers[0].closes, phone.server.closes, tab.notice], [[[4401, 'unauthorized']], [], ''])
  assert.equal(world.issued.length, 1)
  await tab.time.pass(5_000)
  assert.equal(world.sockets.length, 1, '拿不到新憑證，不會自己連回來')
  const again = await device(PHONE, { iatShift: 1000 })
  assert.deepEqual([again.res.status, phone.server.closes, again.server.closes], [101, [[4409, 'replaced']], []])
})

run('#6187 整疊：常駐層旗標關掉，下一次有動靜就把整個帳號的連線收掉，網頁退回 HTTPS', {}, async s => {
  const { world, tab, connect, env, live, linkDeps } = s
  await connect()
  env.ASN_LINK_ENABLED = undefined
  assert.equal(await pushLink(linkDeps, ME.tenant_id, [ME.id], { v: 1, t: 'bell', kind: 'mail' }), 0)
  await settle()
  assert.deepEqual([live().length, world.servers[0].closes[0][0], tab.notice], [0, 4401, ''])
  await pins(tab)
  assert.deepEqual(s.ways(), { https: ['account_chat_pins'], link: [] })
})

test('#6187 整疊：連線退回備援時，被取代的提示與版本說明都收得到，談好版本不算退回', () => {
  const heard = frame => {
    const got = { notes: [], reasons: [] }
    const transport = { open() {}, close() {}, send() {} }
    const link = makeLink({ transport, sink() {}, store: { load: () => 0, save() {} }, clock: { now: () => 0, after: () => 1, cancel() {} }, note: a => got.notes.push(a), onFallback: r => got.reasons.push(r) })
    link.start()
    transport.onopen()
    transport.onmessage(frame)
    return got
  }
  assert.deepEqual(heard({ v: 1, t: 'replaced' }), { notes: [{ t: 'fallback', reason: 'replaced' }], reasons: ['replaced'] })
  assert.deepEqual(heard({ v: 1, t: 'fallback', reason: 'version', why: 'too_old' }), { notes: [{ t: 'fallback', reason: 'version', why: 'too_old' }], reasons: ['version'] })
  assert.deepEqual(heard({ v: 1, t: 'hello' }), { notes: [{ t: 'agreed', v: 1 }], reasons: [] })
})

test('#6187 整疊：版本不合時補漏才回來，不當成連線接好了；門鈴也斷了就照樣提示', async () => {
  let answered
  const world = linkWorld({ api: action => action === 'resume' ? new Promise(res => { answered = () => res({ status: 200, body: { v: 1, mail: [], rooms: [], cursor: { v: 1, mail: null, rooms: {} }, has_more: false } }) }) : null })
  try {
    const tab = world.tab()
    await until(() => world.sockets.length === 1)
    await world.sockets[0].accept()
    await until(() => answered)
    world.sockets[0].push({ v: 1, t: 'fallback', reason: 'version', why: 'too_old' })
    answered()
    await settle()
    assert.deepEqual([tab.services.link.state(), world.logs.filter(l => l.includes(LINK_VERSION_NOTES.too_old)).length], ['fallback', 1])
    for (let i = 0; i < BELL_MAX_FAILURES; i += 1) { world.bells.at(-1).drop(1006); if (i < BELL_MAX_FAILURES - 1) tab.bellRetry(); await settle() }
    assert.equal(tab.notice, 'web_bell_down')
  } finally { answered?.(); world.end(); await spin() }
})
