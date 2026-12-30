import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, deliver, fakeState, inner, NODE, SECRET, sign, TENANT } from './_link_object.mjs'

const INTERNAL = 'link-internal-test-'.padEnd(40, 'i')
const ON = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_INTERNAL_SECRET: INTERNAL }
const OTHER = 'wrk3c3'
const SEC = 1000
const MIN = 60 * SEC
const START = Date.UTC(2026, 11, 30, 1, 0, 30)
const PING = '{"v":1,"t":"ping"}'

async function world(t, { env = ON, answers = [] } = {}) {
  mock.timers.enable({ apis: ['Date'], now: START })
  const real = globalThis.fetch
  const told = []
  globalThis.fetch = async (url, init) => {
    told.push({ url: String(url), init, at: Date.now(), nodes: JSON.parse(new TextDecoder().decode(init.body)).nodes })
    const status = answers.shift() ?? 200
    if (status === 'down') throw new TypeError('network')
    return new Response(JSON.stringify({ ok: status === 200 }), { status })
  }
  t.after(() => {
    globalThis.fetch = real
    mock.timers.reset()
  })
  const state = fakeState()
  state.storage.setAlarm = async (ms) => {
    state.next = ms
    state.alarms.push(ms)
  }
  const link = new AccountLink(state, env)
  const alive = new Set()
  const w = {
    state, link, told,
    async open(node = NODE) {
      const { server } = await accept(link, inner({ 'x-asn-link-node': node }))
      alive.add(server)
      return server
    },
    async cut(ws, code = 1006) {
      alive.delete(ws)
      state.sockets.splice(state.sockets.indexOf(ws), 1)
      await link.webSocketClose(ws, code)
    },
    vanish: (ws) => alive.delete(ws),
    async pass(ms) {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const now = Math.min(Math.floor(Date.now() / SEC) * SEC + SEC, end)
        mock.timers.setTime(now)
        if ((now - START) % (30 * SEC) === 0) for (const ws of alive) await deliver(state, link, ws, PING)
        if (state.next !== undefined && state.next <= now) {
          state.next = undefined
          await link.alarm()
        }
      }
    },
    seconds: () => told.map((x) => [x.nodes.map((n) => n.node), Math.round((x.at - START) / SEC)]),
  }
  return w
}

test('#8822 斷線滿一分鐘沒接回：告訴後台一次，帶那台和斷線那一刻；別台不受影響，之後不再重複', async (t) => {
  const w = await world(t)
  const mine = await w.open()
  await w.open(OTHER)
  await w.pass(10 * SEC)
  await w.cut(mine)
  await w.pass(59 * SEC)
  assert.deepEqual(w.told, [])
  await w.pass(2 * SEC)
  assert.deepEqual(w.told.map((x) => x.nodes), [[{ node: NODE, at_ms: START + 10 * SEC }]])
  await w.pass(10 * MIN)
  assert.equal(w.told.length, 1)
  assert.equal(w.state.saved.has('gone'), false)
})

test('#8822 三十秒內接回：不告訴後台；接回後又斷，從第二次斷線重新算一分鐘', async (t) => {
  const w = await world(t)
  const first = await w.open()
  await w.cut(first)
  await w.pass(30 * SEC)
  const second = await w.open()
  await w.pass(3 * MIN)
  assert.deepEqual(w.told, [])
  await w.cut(second)
  await w.pass(30 * SEC)
  const third = await w.open()
  await w.pass(10 * SEC)
  await w.cut(third)
  await w.pass(55 * SEC)
  assert.deepEqual(w.told, [])
  await w.pass(10 * SEC)
  assert.deepEqual(w.told.map((x) => x.nodes[0].at_ms), [START + 250 * SEC])
})

test('#8822 同一台開了新連線把舊的換掉：舊的關閉不算斷線', async (t) => {
  const w = await world(t)
  const old = await w.open()
  await w.open()
  await w.cut(old, 4409)
  assert.equal(w.state.saved.has('gone'), false)
  await w.pass(5 * MIN)
  assert.deepEqual(w.told, [])
})

test('#8822 拔網路沒有關閉訊號：心跳停了也會發現，最晚約六分鐘；心跳正常的連線一直留著', async (t) => {
  const w = await world(t)
  const mine = await w.open()
  const other = await w.open(OTHER)
  await w.pass(5 * MIN)
  assert.deepEqual([mine.closes, other.closes, w.told], [[], [], []])
  w.vanish(mine)
  const from = Date.now()
  await w.pass(6 * MIN + 5 * SEC)
  assert.deepEqual(mine.closes, [[4401, 'silent']])
  assert.deepEqual(w.told.map((x) => x.nodes.map((n) => n.node)), [[NODE]])
  assert.equal(w.told[0].nodes[0].at_ms, START + 6 * MIN)
  assert.ok(w.told[0].at - from >= 2 * MIN - 30 * SEC && w.told[0].at - from <= 6 * MIN, String(w.told[0].at - from))
  await w.cut(mine, 4401)
  await w.pass(10 * MIN)
  assert.equal(w.told.length, 1)
  assert.deepEqual(other.closes, [])
})

test('#8822 剛連上還沒送過心跳：不會被當成沒聲音', async (t) => {
  const w = await world(t)
  await w.pass(3 * MIN + 20 * SEC)
  const mine = await w.open()
  w.vanish(mine)
  await w.pass(20 * SEC)
  assert.deepEqual(mine.closes, [])
  await w.pass(5 * MIN)
  assert.deepEqual(mine.closes, [[4401, 'silent']])
})

test('#8822 巡心跳固定每四分鐘一次：一直有人連上也不會把下一次往後推', async (t) => {
  const w = await world(t)
  const dead = await w.open()
  w.vanish(dead)
  for (let i = 0; i < 7; i++) {
    await w.open(`n${i}`)
    await w.pass(MIN)
  }
  assert.deepEqual(dead.closes, [[4401, 'silent']])
  const before = w.state.alarms.length
  await w.pass(20 * MIN)
  const more = w.state.alarms.length - before
  assert.ok(more >= 4 && more <= 5, String(more))
})

test('#8822 連線到期沒續：先關掉，等一分鐘沒回來才告訴後台', async (t) => {
  const w = await world(t)
  const mine = await w.open()
  await w.pass(30 * MIN + SEC)
  assert.deepEqual(mine.closes, [[4401, 'expired']])
  w.vanish(mine)
  await w.cut(mine, 4401)
  await w.pass(50 * SEC)
  assert.deepEqual(w.told, [])
  await w.pass(12 * SEC)
  assert.deepEqual(w.told.map((x) => x.nodes[0].node), [NODE])
  await w.pass(5 * MIN)
  assert.equal(w.told.length, 1)
})

test('#8822 後台一時不通或出錯：每分鐘再試，成功就停；一直不通就在有效期過完前放棄；後台不收就不再試', async (t) => {
  const w = await world(t, { answers: ['down', 503, 429, 200] })
  await w.cut(await w.open())
  await w.pass(10 * MIN)
  assert.deepEqual(w.seconds().map(([, s]) => s), [60, 120, 180, 240])
  assert.deepEqual(new Set(w.told.map((x) => x.nodes[0].at_ms)), new Set([START]))
})

test('#8822 後台一直不通：十二分半後放棄，不留紀錄', async (t) => {
  const w = await world(t, { answers: Array(50).fill(500) })
  await w.cut(await w.open())
  await w.pass(30 * MIN)
  assert.equal(w.told.length, 12)
  assert.equal(w.state.saved.has('gone'), false)
  assert.equal(w.state.next, undefined)
})

test('#8822 還沒部署的舊後台回 4xx：只試一次', async (t) => {
  const w = await world(t, { answers: [401] })
  await w.cut(await w.open())
  await w.pass(10 * MIN)
  assert.equal(w.told.length, 1)
})

test('#8822 送出去的請求：打後台的 link_gone，用內部機密簽、綁帳號和內容、三十秒內有效，不帶別的憑證', async (t) => {
  const w = await world(t)
  await w.cut(await w.open())
  await w.pass(61 * SEC)
  const [{ url, init, at }] = w.told
  assert.match(url, /\/functions\/v1\/relay\?action=link_gone$/)
  assert.deepEqual([init.method, init.redirect, Object.keys(init.headers).sort()], ['POST', 'manual', ['content-type', 'x-asn-link-gone']])
  const [head, body, sig] = init.headers['x-asn-link-gone'].split('.')
  assert.equal(sig, crypto.createHmac('sha256', INTERNAL).update(`${head}.${body}`).digest('base64url'))
  const claims = JSON.parse(Buffer.from(body, 'base64url'))
  assert.deepEqual([claims.asn_scope, claims.asn_tenant, claims.exp - claims.iat], ['link-gone', TENANT, 30])
  assert.equal(claims.iat, Math.floor(at / SEC))
  assert.equal(claims.bh, crypto.createHash('sha256').update(init.body).digest('base64url'))
})

test('#8822 沒設內部機密或旗標關著：不記、不說、不多排鬧鐘、附掛資料不多欄位', async (t) => {
  const w = await world(t, { env: { ...ON, ASN_LINK_INTERNAL_SECRET: undefined } })
  const mine = await w.open()
  assert.deepEqual(w.state.alarms, [mine.attachment.connExp * SEC])
  w.vanish(mine)
  await w.pass(10 * MIN)
  assert.deepEqual(mine.closes, [])
  await w.cut(mine)
  await w.pass(5 * MIN)
  assert.deepEqual([w.told, w.state.saved.has('gone')], [[], false])
})

test('#8822 等一分鐘的中途旗標被關掉：清掉紀錄，不告訴後台', async (t) => {
  const env = { ...ON }
  const w = await world(t, { env })
  await w.cut(await w.open())
  env.ASN_LINK_ENABLED = '0'
  await w.pass(5 * MIN)
  assert.deepEqual([w.told, w.state.saved.has('gone'), w.state.next], [[], false, undefined])
})

test('#8822 續期照舊延長，不影響心跳判斷；連線異常也算斷線', async (t) => {
  const w = await world(t)
  const mine = await w.open()
  await w.pass(10 * SEC)
  await w.link.webSocketMessage(mine, JSON.stringify({ t: 'renew', token: sign({ exp: Math.floor(Date.now() / SEC) + 90 }) }))
  await w.pass(5 * MIN)
  assert.deepEqual(mine.closes, [])
  w.vanish(mine)
  w.state.sockets.length = 0
  await w.link.webSocketError(mine)
  await w.pass(61 * SEC)
  assert.equal(w.told.length, 1)
})

test('#8822 常駐層自己關掉的連線（撤銷、續期失敗、版本太舊）沒回來，也算斷線', async (t) => {
  const ways = {
    撤銷: (w) => w.link.fetch(new Request('https://relay.myasn.app/link/internal', { method: 'POST', headers: { 'x-asn-link-iat': String(Math.floor(Date.now() / SEC)) }, body: JSON.stringify({ v: 1, op: 'revoke', node: NODE }) })),
    續期失敗: (w, ws) => w.link.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: 'x' })),
    版本不認得: (w, ws) => w.link.webSocketMessage(ws, JSON.stringify({ v: 999, t: 'hello', kind: 'app' })),
  }
  for (const [name, step] of Object.entries(ways)) {
    await t.test(name, async (t) => {
      const w = await world(t)
      const mine = await w.open()
      await step(w, mine)
      assert.equal(mine.attachment.connExp, 0)
      w.vanish(mine)
      await w.cut(mine, 4401)
      await w.pass(61 * SEC)
      assert.deepEqual(w.told.map((x) => x.nodes), [[{ node: NODE, at_ms: START }]])
    })
  }
})

test('#8822 沒有心跳時用的關閉碼，電腦和手機當成一般斷線馬上重連，不會休息五分鐘', () => {
  const rust = fs.readFileSync(new URL('../../app/src-tauri/src/mailroom/link_run.rs', import.meta.url), 'utf8')
  assert.match(rust, /const CLOSE_EXPIRED: u16 = 4401;/)
  assert.match(rust, /Some\(c\) if c != CLOSE_EXPIRED && APP_CLOSES\.contains\(&c\) => FailKind::Refused/)
})

test('#8822 巡心跳到點的那一刻剛好有別台連上：這一輪照樣巡，不會往後推四分鐘', async (t) => {
  const w = await world(t)
  const dead = await w.open()
  w.vanish(dead)
  await w.pass(3 * MIN + 29 * SEC)
  assert.deepEqual(dead.closes, [])
  mock.timers.setTime(START + 3 * MIN + 30 * SEC)
  await w.open(OTHER)
  assert.ok(w.state.next <= Date.now(), String(w.state.next - Date.now()))
})

test('#8822 正在告訴後台的時候又接回、又斷：新的那次斷線留著，再過一分鐘另外說一次', async (t) => {
  const w = await world(t)
  await w.cut(await w.open())
  await w.pass(59 * SEC)
  const send = globalThis.fetch
  let again
  globalThis.fetch = async (...args) => {
    globalThis.fetch = send
    mock.timers.setTime(Date.now() + 2 * SEC)
    again = Date.now()
    await w.cut(await w.open())
    return send(...args)
  }
  await w.pass(2 * MIN)
  assert.deepEqual(w.told.map((x) => x.nodes[0].at_ms), [START, again])
})

test('#8822 一次最多說兩百台，剩下的下一輪接著說', async (t) => {
  const w = await world(t)
  for (let i = 0; i < 203; i++) await w.cut(await w.open(`n${i}`))
  await w.pass(63 * SEC)
  assert.deepEqual(w.told.map((x) => x.nodes.length), [200, 3])
})

test('#8822 心跳停多久才算沒聲音：九十秒還不算，滿兩分鐘那一刻就算', async (t) => {
  for (const [last, silentAt] of [[2 * MIN, 450 * SEC], [90 * SEC, 210 * SEC]]) {
    await t.test(`最後一次心跳在第 ${last / SEC} 秒`, async (t) => {
      const w = await world(t)
      const mine = await w.open()
      await w.pass(last)
      w.vanish(mine)
      await w.pass(silentAt - last - SEC)
      assert.deepEqual(mine.closes, [])
      await w.pass(SEC)
      assert.deepEqual(mine.closes, [[4401, 'silent']])
    })
  }
})

test('#8822 告訴後台沒成功要留紀錄：後台不收、後台出錯或不通寫得出是哪一種，不寫是哪一台；成功不寫', async (t) => {
  for (const [answer, line] of [[401, 'link gone_refused'], [500, 'link gone_failed'], ['down', 'link gone_failed'], [200, null]]) {
    await t.test(String(answer), async (t) => {
      const w = await world(t, { answers: [answer] })
      const warn = t.mock.method(console, 'warn', () => {})
      await w.cut(await w.open())
      await w.pass(61 * SEC)
      const said = warn.mock.calls.map((c) => c.arguments.join(' ')).filter((x) => x.includes('gone'))
      assert.deepEqual(said, line ? [line] : [])
      assert.ok(!warn.mock.calls.flatMap((c) => c.arguments).join(' ').includes(NODE))
    })
  }
})
