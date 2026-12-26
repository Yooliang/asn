import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { createLinkCore, LINK_CLOSE_REPLACED, LINK_DEFAULTS, makeLink } from '../../app/ui/lib/link/link-core.mjs'
import { accept, deliver, fakeSocket, fakeState, inner, NODE, now, SECRET, sign, TENANT } from './_link_object.mjs'

const HEARTBEAT = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/link-core.json', import.meta.url), 'utf8')).heartbeat
const OTHER = 'wrk3c3'
const env = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET }
const live = (state) => new AccountLink(state, env).connections().map((c) => c.node).sort()

test('#6211 心跳：用戶端核心真的送出的字串，跟物件登記的自動回應、共用向量三邊一字不差，回應讓核心保持連線', async () => {
  const state = fakeState()
  await accept(new AccountLink(state, env), inner())
  assert.deepEqual({ ping: state.autoResponse.request, pong: state.autoResponse.response }, HEARTBEAT)
  const core = createLinkCore()
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 0 })
  for (let round = 1; round <= 5; round += 1) {
    const at = round * LINK_DEFAULTS.pingMs
    const [ping, ...rest] = core.handle({ t: 'tick', now: at })
    assert.deepEqual(rest, [])
    assert.equal(JSON.stringify(ping.frame), state.autoResponse.request)
    assert.deepEqual(core.handle({ t: 'frame', now: at + 1, frame: JSON.parse(state.autoResponse.response) }), [])
    assert.equal(core.snapshot().misses, 0)
  }
  assert.equal(core.state(), 'connected')
})

test('#6211 心跳不喚醒物件：平台自動回，物件的訊息處理一次都沒跑；其他訊息照常進物件', async () => {
  const state = fakeState()
  const link = new AccountLink(state, env)
  const { server } = await accept(link, inner())
  let woken = 0
  const handle = link.webSocketMessage.bind(link)
  link.webSocketMessage = async (...args) => {
    woken += 1
    return handle(...args)
  }
  for (let i = 0; i < 10; i += 1) assert.equal(await deliver(state, link, server, HEARTBEAT.ping), 'auto')
  assert.equal(woken, 0)
  assert.deepEqual(server.sent, Array(10).fill(HEARTBEAT.pong))
  const exp = now() + 100
  assert.equal(await deliver(state, link, server, JSON.stringify({ t: 'renew', token: sign({ exp }) })), 'woken')
  assert.equal(server.attachment.tokenExp, exp)
})

test('#6211 登記：附件記節點、帳號、連線編號、憑證簽發與到期，每條連線編號不同', async () => {
  const state = fakeState()
  const link = new AccountLink(state, env)
  const a = await accept(link, inner())
  const b = await accept(link, inner({ 'x-asn-link-node': OTHER }))
  assert.deepEqual(Object.keys(a.server.attachment).sort(), ['conn', 'connExp', 'node', 'tenant', 'tokenExp', 'tokenIat'])
  assert.deepEqual([a.server.attachment.tenant, a.server.attachment.node], [TENANT, NODE])
  assert.match(a.server.attachment.conn, /^[0-9a-f-]{36}$/)
  assert.notEqual(a.server.attachment.conn, b.server.attachment.conn)
  assert.deepEqual(live(state), [OTHER, NODE].sort())
})

test('#6211 同節點新連線取代舊連線：舊的先收到通知再以專用碼關閉，只剩新的一條，別的節點不動', async () => {
  const state = fakeState()
  const link = new AccountLink(state, env)
  const other = await accept(link, inner({ 'x-asn-link-node': OTHER }))
  const old = await accept(link, inner())
  const order = []
  old.server.send = (text) => order.push(['send', JSON.parse(text)])
  old.server.close = (code, reason) => order.push(['close', code, reason])
  const fresh = await accept(link, inner())
  assert.deepEqual(order, [['send', { v: 1, t: 'replaced' }], ['close', LINK_CLOSE_REPLACED, 'replaced']])
  assert.deepEqual([fresh.server.closes, fresh.server.sent, other.server.closes, other.server.sent], [[], [], [], []])
  assert.deepEqual(link.connections().map((c) => c.ws), [other.server, fresh.server])
})

test('#6211 休眠醒來（新的物件實例）只靠連線附件重建登記，照樣會取代舊連線', async () => {
  const state = fakeState()
  const old = await accept(new AccountLink(state, env), inner())
  assert.deepEqual(live(state), [NODE])
  const awake = new AccountLink(state, env)
  const fresh = await accept(awake, inner())
  assert.deepEqual(old.server.closes, [[LINK_CLOSE_REPLACED, 'replaced']])
  assert.deepEqual(new AccountLink(state, env).connections().map((c) => c.conn), [fresh.server.attachment.conn])
})

test('#6211 已關或已到期的連線不算在登記裡，被取代的連線再送訊息也不處理；舊連線已經斷掉時新連線照樣接上', async () => {
  const expired = fakeSocket({ tenant: TENANT, node: OTHER, conn: 'x', tokenExp: 1, connExp: now() - 1 })
  const state = fakeState([expired])
  const link = new AccountLink(state, env)
  const old = await accept(link, inner())
  for (const name of ['send', 'close']) {
    old.server[name] = () => {
      throw new TypeError('already closed')
    }
  }
  const { res } = await accept(link, inner())
  assert.equal(res.status, 101)
  assert.equal(link.connections().length, 1)
  const exp = old.server.attachment.tokenExp
  await link.webSocketMessage(old.server, JSON.stringify({ t: 'renew', token: sign({ exp: exp + 30 }) }))
  assert.equal(old.server.attachment.tokenExp, exp)
  assert.equal(link.connections().length, 1)
})

test('#6211 兩個用戶端用同一個節點：不會互相踢來踢去，一小時內重連次數有上限', () => {
  let nowMs = 0
  let current = null
  const opens = []
  const timers = []
  const client = (name) => {
    const transport = {
      open() {
        opens.push([name, nowMs])
        const previous = current
        current = transport
        if (previous) {
          previous.onmessage({ v: 1, t: 'replaced' })
          previous.onclose(LINK_CLOSE_REPLACED)
        }
        transport.onopen()
      },
      close() {},
      send(frame) {
        if (frame.t === 'ping' && current === transport) timers.push({ at: nowMs + 1, fn: () => transport.onmessage({ v: 1, t: 'pong' }) })
      },
    }
    const clock = {
      now: () => nowMs,
      after(ms, fn) {
        const timer = { at: nowMs + ms, fn }
        timers.push(timer)
        return timer
      },
      cancel(timer) {
        const i = timers.indexOf(timer)
        if (i >= 0) timers.splice(i, 1)
      },
    }
    return makeLink({ transport, clock, sink() {}, store: { load: () => 0, save() {} } })
  }
  const a = client('甲')
  const b = client('乙')
  a.start()
  b.start()
  assert.deepEqual([a.state(), b.state()], ['fallback', 'connected'])
  while (timers.length && nowMs < 3_600_000) {
    timers.sort((x, y) => x.at - y.at)
    const next = timers.shift()
    nowMs = next.at
    next.fn()
  }
  assert.ok(opens.length <= 2 + 3_600_000 / LINK_DEFAULTS.replacedMs, `重連 ${opens.length} 次`)
  assert.ok(opens.length > 2)
  assert.equal([a.state(), b.state()].filter((s) => s === 'connected').length, 1)
})
