import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { linkClaims } from '../functions/_shared/link_token.ts'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV, pushLink, revokeLink } from '../functions/_shared/link_internal.ts'
import { WEB_IDLE_OPTIONS } from '../functions/_shared/web_idle.ts'
import { accept, fakeSocket, fakeState, inner, NODE, now, SECRET, sign, TENANT } from './_link_object.mjs'

const INTERNAL = 'link-internal-secret-'.padEnd(44, 'y')
const ON = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET }
const HALF_HOUR = 1800
const near = (at, want) => assert.ok(Math.abs(at - want) <= 2, `${at} 應該接近 ${want}`)
const issued = (ends_at, extra = {}) => sign({ ...linkClaims({ id: NODE, tenant_id: TENANT, ends_at }, Date.now()), ...extra })

async function connect(token, spoof = {}) {
  const passed = []
  const env = { ...ON, ASN_LINK: { idFromName: (n) => n, get: () => ({ fetch: async (req) => { passed.push(Object.fromEntries(req.headers)); return new Response(null, { status: 204 }) } }) } }
  const { status } = await worker.fetch(new Request('https://relay.myasn.app/link', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': `asn-link.v1, ${token}`, ...spoof } }), env)
  if (!passed.length) return { status }
  const state = fakeState()
  const { res, server } = await accept(new AccountLink(state, ON), passed[0])
  return { status: res.status, server, state }
}

async function renew(token) {
  const ws = fakeSocket({ tenant: TENANT, node: NODE, tokenExp: now() + 10, connExp: now() + 300 })
  const state = fakeState([ws])
  await new AccountLink(state, ON).webSocketMessage(ws, JSON.stringify({ t: 'renew', token }))
  return { ws, state }
}

test('#6843 登入期限比 30 分鐘早：連上與續期都只給到登入期限，鬧鐘排在那時候，到了就關', async () => {
  const until = now() + 400
  const first = await connect(issued(until))
  assert.equal(first.status, 101)
  assert.equal(first.server.attachment.connExp, until)
  assert.equal(first.state.alarms.at(-1), until * 1000)
  const { ws, state } = await renew(issued(until))
  assert.equal(ws.attachment.connExp, until)
  assert.equal(state.alarms.at(-1), until * 1000)
  assert.deepEqual(ws.sent.map((m) => JSON.parse(m)), [{ t: 'renewed', exp: until }])
  const later = Date.now() + 401_000
  const realNow = Date.now
  Date.now = () => later
  try {
    await new AccountLink(state, ON).alarm()
  } finally {
    Date.now = realNow
  }
  assert.deepEqual(ws.closes, [[4401, 'expired']])
})

test('#6843 登入期限還很久、或舊憑證沒有這一欄：照舊 30 分鐘；用戶端自己帶期限標頭不算數', async () => {
  for (const token of [issued(now() + 14 * 86400), issued(undefined), sign()]) {
    near((await connect(token)).server.attachment.connExp, now() + HALF_HOUR)
    near((await renew(issued(undefined, { exp: now() + 90 }))).ws.attachment.connExp, now() + HALF_HOUR)
  }
  near((await connect(sign(), { 'x-asn-link-until': String(now() + 60) })).server.attachment.connExp, now() + HALF_HOUR)
  near((await connect(issued(now() + 400), { 'x-asn-link-until': String(now() + 9000) })).server.attachment.connExp, now() + 400)
})

test('#6843 登入期限已經過了、或不是整數：連不上，續期就關掉', async () => {
  for (const asn_until of [now() - 1, 'x', String(now() + 400), now() + 400.5, null]) {
    assert.equal((await connect(sign({ asn_until }))).status, 401, String(asn_until))
    assert.deepEqual((await renew(sign({ asn_until }))).ws.closes, [[4401, 'unauthorized']], String(asn_until))
  }
  for (const until of ['', 'x', String(now() - 1)]) {
    const { res } = await accept(new AccountLink(fakeState(), ON), inner({ 'x-asn-link-until': until }))
    assert.equal(res.status, 401, until)
  }
})

test('#6843 閒置不會早於連線到期：最短的閒置檔位比「剛拿到憑證、壓線才連上」的連線還長', () => {
  const worker = fs.readFileSync(new URL('../../cloudflare/relay-proxy/worker.js', import.meta.url), 'utf8')
  const seconds = (name) => Number(worker.match(new RegExp(`const ${name} = (\\d+)\\n`))[1])
  const touchedEvery = 30
  assert.ok(Math.min(...WEB_IDLE_OPTIONS) * 60 > seconds('LINK_CONN_SECONDS') + seconds('LINK_TOKEN_MAX_TTL') + seconds('LINK_IAT_SKEW') + touchedEvery)
})

const pair = () => [NODE, 'wrk3c3'].map((node) => fakeSocket({ tenant: TENANT, node, tokenExp: now() + 60, connExp: now() + 900 }))
const OFF = [{}, { ASN_LINK_ENABLED: '0' }, { ASN_LINK_ENABLED: '' }]

test('#6843 Worker 旗標關了：物件一醒來（來訊息、鬧鐘）就關掉整個帳號的連線，不續期、不再排鬧鐘；旗標開著時不關', async () => {
  const wake = {
    來訊息: (link, ws) => link.webSocketMessage(ws, JSON.stringify({ t: 'renew', token: sign({ exp: now() + 90 }) })),
    鬧鐘: (link) => link.alarm(),
  }
  for (const [name, step] of Object.entries(wake)) {
    for (const flag of OFF) {
      const sockets = pair()
      const state = fakeState(sockets)
      await step(new AccountLink(state, { ASN_LINK_TOKEN_SECRET: SECRET, ...flag }), sockets[0])
      assert.deepEqual(sockets.map((ws) => [ws.closes, ws.sent, ws.attachment.connExp]), [[[[4401, 'disabled']], [], 0], [[[4401, 'disabled']], [], 0]], name)
      assert.deepEqual(state.alarms, [], name)
    }
    const sockets = pair()
    await step(new AccountLink(fakeState(sockets), ON), sockets[0])
    assert.deepEqual(sockets.map((ws) => ws.closes), [[], []], name)
  }
})

test('#6843 Worker 旗標關了：後台下一次推送或撤銷就關掉那個帳號的連線，內容不送；對外照舊回 404，憑證不對的不碰物件', async () => {
  for (const flag of OFF) {
    for (const call of [(d) => pushLink(d, TENANT, [NODE], { v: 1, t: 'bell' }), (d) => revokeLink(d, TENANT, 'other')]) {
      const sockets = pair()
      const state = fakeState(sockets)
      const names = []
      const statuses = []
      const env = { ASN_LINK_TOKEN_SECRET: SECRET, [LINK_INTERNAL_SECRET_ENV]: INTERNAL, ...flag }
      env.ASN_LINK = { idFromName: (n) => (names.push(n), n), get: () => ({ fetch: (req) => new AccountLink(state, env).fetch(req) }) }
      const backend = (secret) => ({
        env: (k) => ({ [LINK_INTERNAL_SECRET_ENV]: secret, [LINK_INTERNAL_URL_ENV]: 'https://relay.myasn.app/link/internal' })[k],
        now: Date.now,
        fetch: async (url, init) => {
          const res = await worker.fetch(new Request(url, init), env)
          statuses.push([res.status, await res.clone().text()])
          return res
        },
      })
      const warn = console.warn
      console.warn = () => {}
      try {
        await call(backend('x'.repeat(40)))
        assert.deepEqual([names, sockets[0].closes], [[], []])
        assert.equal(await call(backend(INTERNAL)), 0)
      } finally {
        console.warn = warn
      }
      assert.deepEqual(names, [TENANT])
      assert.deepEqual(sockets.map((ws) => [ws.closes, ws.sent]), [[[[4401, 'disabled']], []], [[[4401, 'disabled']], []]])
      assert.deepEqual(statuses, [[404, 'Not Found'], [404, 'Not Found']])
    }
  }
})
