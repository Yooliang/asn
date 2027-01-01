import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, fakeState, opening, PROTO } from './_link_object.mjs'
import { tokenOf, WEB_ORIGIN, withEnv } from './_relay_entry.mjs'
import { post, U1, world } from './_retry_world.mjs'
import { uplinkEnv } from './_uplink_call.mjs'

const INTERNAL = 'link-internal-test-'.padEnd(40, 'i')
const URL_IN = 'https://relay.myasn.app/link/internal'
const FLAGS = { ...uplinkEnv, ASN_LINK_WEB: '1', ASN_LINK_WEB_UPLINK: '1', ASN_LINK_INTERNAL_SECRET: INTERNAL, ASN_LINK_INTERNAL_URL: URL_IN }
export const frames = ws => ws.sent.map(x => JSON.parse(x))
export const said = (ws, t) => frames(ws).filter(f => f.t === t)

export async function stack(t) {
  withEnv(t, FLAGS)
  const w = await world()
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push":true}'::jsonb where owner_user = '${U1}'`)
  const state = fakeState()
  const env = { ASN_LINK_ENABLED: '1', ASN_LINK_UPLINK_ENABLED: '1', ...FLAGS }
  const object = new AccountLink(state, env)
  env.ASN_LINK = { idFromName: n => n, get: () => ({ fetch: req => object.fetch(req) }) }
  w.backend.outside = (url, init) => String(url) === URL_IN ? worker.fetch(new Request(url, init), env) : null
  const upstream = []
  const real = globalThis.fetch
  globalThis.fetch = (url, init) => { upstream.push([url, init]); return w.handle(new Request(url, init)) }
  t.after(() => { globalThis.fetch = real })
  const token = async who => (await w.ok('link_token', post(who))).token
  const offer = (tok, web) => accept({ fetch: () => worker.fetch(opening({ 'sec-websocket-protocol': `${PROTO}, ${tok}`, ...(web ? { origin: WEB_ORIGIN, 'user-agent': 'UA' } : {}) }), env) })
  const join = async who => { const got = await offer(await token(who), who.web); assert.equal(got.res.status, 101); return got.server }
  let nth = 0
  const ask = async (ws, who, a, b) => {
    nth += 1
    await object.webSocketMessage(ws, JSON.stringify({ v: 1, t: 'req', id: `r${nth}`, a, b, ...(who.user ? { s: tokenOf(who.user, who.web?.session) } : {}), ...(who.web ? { d: who.web.device } : {}) }))
    return frames(ws).findLast(f => f.t === 'res')
  }
  const posts = async () => (await w.db.query('select count(*)::int n from relay.room_messages')).rows[0].n
  return { w, env, object, upstream, token, offer, join, ask, posts }
}
