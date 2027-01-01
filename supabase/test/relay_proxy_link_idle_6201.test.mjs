import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, deliver, fakeState, inner, NODE, now, SECRET, sign } from './_link_object.mjs'

const WORKER = fs.readFileSync(new URL('../../cloudflare/relay-proxy/worker.js', import.meta.url), 'utf8')
const env = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET }
const envGone = { ...env, ASN_LINK_INTERNAL_SECRET: 'link-internal-test-'.padEnd(40, 'i') }
const OTHER = 'wrk3c3'
const KEEPS_AWAKE = [/\bsetInterval\b/, /\.accept\(/, /\baddEventListener\b/, /\bwaitUntil\b/]
const awakeWords = (src) => KEEPS_AWAKE.filter((re) => re.test(src)).map(String)

async function watchIdle(make, steps) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval }
  const open = new Set()
  const state = fakeState()
  for (const [name, op] of Object.entries(state.storage)) {
    state.storage[name] = async (...args) => {
      const ticket = { storage: name }
      open.add(ticket)
      await new Promise((done) => real.setTimeout(done, 2))
      open.delete(ticket)
      return op(...args)
    }
  }
  const timers = new Map()
  const start = (kind, once) => (fn, ms, ...args) => {
    const id = real[kind](() => {
      if (once) timers.delete(id)
      fn(...args)
    }, ms)
    timers.set(id, `${kind} ${ms}`)
    return id
  }
  const stop = (kind) => (id) => {
    timers.delete(id)
    real[kind](id)
  }
  Object.assign(globalThis, { setTimeout: start('setTimeout', true), setInterval: start('setInterval', false), clearTimeout: stop('clearTimeout'), clearInterval: stop('clearInterval') })
  try {
    const link = make(state)
    const left = {}
    for (const [name, step] of Object.entries(steps)) {
      await step({ link, state })
      const busy = [...open, ...timers.values()]
      if (busy.length) left[name] = busy
    }
    return { left, state }
  } finally {
    Object.assign(globalThis, real)
    for (const id of timers.keys()) real.clearInterval(id)
  }
}

const internal = (command) => new Request('https://relay.myasn.app/link/internal', { method: 'POST', headers: { 'x-asn-link-iat': String(now()) }, body: JSON.stringify(command) })
const lifeSteps = () => {
  let mine
  let other
  return {
    連上: async ({ link }) => {
      mine = (await accept(link, inner())).server
      other = (await accept(link, inner({ 'x-asn-link-node': OTHER }))).server
    },
    被取代: async ({ link }) => {
      mine = (await accept(link, inner())).server
    },
    心跳: async ({ link, state }) => assert.equal(await deliver(state, link, mine, state.autoResponse.request), 'auto'),
    看不懂的訊息: async ({ link, state }) => assert.equal(await deliver(state, link, mine, '{"t":"unknown"}'), 'woken'),
    續期: async ({ link, state }) => {
      await deliver(state, link, mine, JSON.stringify({ t: 'renew', token: sign({ exp: mine.attachment.tokenExp + 30 }) }))
      assert.equal(JSON.parse(mine.sent.at(-1)).t, 'renewed')
    },
    推下行: async ({ link }) => assert.equal((await (await link.fetch(internal({ v: 1, op: 'push', nodes: [NODE], frame: { v: 1, t: 'bell' } }))).json()).delivered, 1),
    撤銷: async ({ link }) => assert.equal((await (await link.fetch(internal({ v: 1, op: 'revoke', node: NODE }))).json()).closed, 1),
    鬧鐘: ({ link }) => link.alarm(),
    關閉: ({ link }) => link.webSocketClose(other, 1000),
  }
}

test('#6201 閒置時物件能休眠：連上、心跳、續期、推下行、撤銷、鬧鐘、關閉每一步做完，都沒有留下跑到一半的工作或計時器', async () => {
  for (const each of [env, envGone]) {
    const { left, state } = await watchIdle((s) => new AccountLink(s, each), lifeSteps())
    assert.deepEqual(left, {})
    assert.ok(state.alarms.length > 0)
  }
})

test('#6201 鬧鐘不會把閒置的物件一直叫醒：有連線時下一次排在到期時，沒有連線也沒有撤銷紀錄就不再排', async () => {
  let server
  let before
  const { state } = await watchIdle((s) => new AccountLink(s, env), {
    連上: async ({ link }) => {
      server = (await accept(link, inner())).server
    },
    有連線時的鬧鐘: async ({ link, state }) => {
      await link.alarm()
      assert.equal(state.alarms.at(-1), server.attachment.connExp * 1000)
      assert.ok(state.alarms.every((ms) => ms >= (now() + 600) * 1000))
    },
    沒有連線時的鬧鐘: async ({ link, state }) => {
      server.serializeAttachment({ ...server.attachment, connExp: now() - 1 })
      before = state.alarms.length
      await link.alarm()
    },
  })
  assert.equal(state.alarms.length, before)
})

test('#8822 要回報斷線時，閒置的物件只多了固定格子上的巡心跳：間隔四分鐘，同一格裡醒幾次都排同一個時間', async () => {
  const { state } = await watchIdle((s) => new AccountLink(s, envGone), {
    連上: ({ link }) => accept(link, inner()),
    別台連上: ({ link }) => accept(link, inner({ 'x-asn-link-node': OTHER })),
    鬧鐘: ({ link }) => link.alarm(),
  })
  const gaps = state.alarms.map((ms) => ms % 240_000)
  assert.deepEqual(gaps, [0, 0, 0])
  assert.ok(Math.max(...state.alarms) - Math.min(...state.alarms) <= 240_000)
})

test('#6201 常駐層用能休眠的接法，不用會讓物件醒著的寫法', () => {
  assert.deepEqual(awakeWords(WORKER), [])
  assert.match(WORKER, /this\.state\.acceptWebSocket\(server\)/)
  assert.match(WORKER, /setWebSocketAutoResponse\(/)
  for (const line of ['setInterval(tick, 30000)', 'server.accept()', "server.addEventListener('message', onMessage)", 'ctx.waitUntil(loop())']) assert.equal(awakeWords(line).length, 1, line)
})

test('#6201 守門真的擋得住：留著長計時器、週期計時器，或沒等儲存做完，都會被抓到', async () => {
  const bad = {
    週期計時器: class extends AccountLink {
      async fetch(req) {
        setInterval(() => {}, 30_000)
        return super.fetch(req)
      }
    },
    長計時器: class extends AccountLink {
      async fetch(req) {
        setTimeout(() => {}, 60_000)
        return super.fetch(req)
      }
    },
    沒等儲存做完: class extends AccountLink {
      async schedule() {
        super.schedule()
      }
    },
  }
  for (const [name, Bad] of Object.entries(bad)) {
    const { left } = await watchIdle((s) => new Bad(s, env), { 連上: lifeSteps().連上 })
    assert.ok(left.連上?.length > 0, name)
  }
  class Tidy extends AccountLink {
    async fetch(req) {
      clearTimeout(setTimeout(() => {}, 60_000))
      return super.fetch(req)
    }
  }
  assert.deepEqual((await watchIdle((s) => new Tidy(s, env), { 連上: lifeSteps().連上 })).left, {})
})
