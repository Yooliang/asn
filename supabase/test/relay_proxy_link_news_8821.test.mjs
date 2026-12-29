import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'
import { LINK_NEWS_NODES_MAX, pushNews } from '../functions/_shared/link_push.ts'
import { accept, fakeState, inner, SECRET } from './_link_object.mjs'

const INTERNAL = 'link-news-test-'.padEnd(40, 'n')
const [MINE, THEIRS] = [4, 5].map(n => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`)
const NEWS = [{ kind: 'roster' }, { kind: 'launchers' }, { kind: 'device_prefs', rev: 3 }, { kind: 'chat_pins', rev: 4 }, { kind: 'room_seen', room: 'g0123456789ab', read_seq: 12 }]
const ENDS = {
  app: { kind: 'app', news: 1 }, web: { kind: 'web', news: 1 }, headless: { kind: 'headless', news: 1 }, cloud: { kind: 'cloud-agent-node', news: 1 },
  oldApp: { kind: 'app' }, oldWeb: { kind: 'web' }, later: { kind: 'app', news: 99 }, odd: { kind: 'constructor', news: 1 }, zero: { kind: 'app', news: 0 }, word: { kind: 'app', news: 'x' }, silent: null,
}

async function world() {
  const states = { [MINE]: fakeState(), [THEIRS]: fakeState() }
  const env = {
    ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, [LINK_INTERNAL_SECRET_ENV]: INTERNAL,
    ASN_LINK: { idFromName: name => name, get: id => ({ fetch: req => new AccountLink(states[id], env).fetch(req) }) },
  }
  const sockets = {}
  for (const [node, tenant] of [...Object.keys(ENDS).map(n => [n, MINE]), ['theirs', THEIRS]]) {
    const link = new AccountLink(states[tenant], env)
    sockets[node] = (await accept(link, inner({ 'x-asn-link-tenant': tenant, 'x-asn-link-node': node }))).server
    const hello = node === 'theirs' ? ENDS.app : ENDS[node]
    if (hello) await link.webSocketMessage(sockets[node], JSON.stringify({ v: 1, t: 'hello', ver: '0.4.30', ...hello }))
    sockets[node].sent.length = 0
  }
  const link = {
    env: k => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.myasn.app/link/internal' })[k],
    now: Date.now, fetch: (url, init) => worker.fetch(new Request(url, init), env),
  }
  const tell = (nodes, news) => pushNews({ rpc: async () => ({ data: [{ tenant: MINE, nodes }], error: null }), link }, { from: 'x' }, news)
  const got = () => Object.fromEntries(Object.entries(sockets).filter(([, ws]) => ws.sent.length).map(([n, ws]) => [n, ws.sent.map(t => JSON.parse(t))]))
  return { tell, got, states, env, sockets, link }
}

test('#8821 真的 Worker：新種類只給報過新版本的電腦、手機、網頁；報更高級數的照 Worker 認得的最高一級；沒報過的、不認得的端一個字都收不到，別的帳號也收不到', async () => {
  const { tell, got } = await world()
  for (const news of NEWS) await tell([...Object.keys(ENDS), 'theirs'], news)
  const all = NEWS.map(n => ({ v: 1, t: 'bell', ...n }))
  assert.deepEqual(got(), { app: all, web: all, later: all })
})

test('#8821 真的 Worker：只送名單上的那幾台', async () => {
  const { tell, got } = await world()
  await tell(['web'], NEWS[1])
  assert.deepEqual(got(), { web: [{ v: 1, t: 'bell', kind: 'launchers' }] })
})

test('#8821 真的 Worker：休眠醒來還記得報過什麼；表上沒有的種類不送', async () => {
  const { states, env, sockets, tell, got } = await world()
  assert.equal(new AccountLink(states[MINE], env).news(['app'], { v: 1, t: 'bell', kind: 'roster' }), 1)
  assert.equal(sockets.app.sent.length, 1)
  sockets.app.sent.length = 0
  await tell(['app'], { kind: 'whatever' })
  assert.deepEqual(got(), {})
})

test('#8821 真的 Worker：報過新版本的端，原本的信和指令照舊收', async () => {
  const { states, env, sockets } = await world()
  const link = new AccountLink(states[MINE], env)
  const frames = [{ v: 1, t: 'msg', seq: 1, kind: 'mail', b: {} }, { v: 1, t: 'cmd', kind: 'perm_req' }]
  for (const frame of frames) link.push(['app'], frame)
  assert.deepEqual(sockets.app.sent.map(t => JSON.parse(t)), frames)
})

test('#8821 真的 Worker：一次給滿兩百台也收得下', async () => {
  const { tell, got } = await world()
  await tell(['app', ...Array.from({ length: LINK_NEWS_NODES_MAX + 3 }, (_, i) => `n${i}`)], NEWS[0])
  assert.deepEqual(Object.keys(got()), ['app'])
})
