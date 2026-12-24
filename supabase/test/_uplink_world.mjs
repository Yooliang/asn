import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, fakeState, PROTO, SECRET, sign } from './_link_object.mjs'
import { sha, tokenOf, WEB_ORIGIN, withEnv } from './_relay_entry.mjs'
import { handleLinkToken } from '../functions/_shared/link_token.ts'

export const UPLINK = 'link-uplink-test-'.padEnd(40, 'u')
export const WORKER_ENV = { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_UPLINK_ENABLED: '1', ASN_LINK_UPLINK_SECRET: UPLINK }

export function linkedWorld(t, w) {
  withEnv(t, { ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_UPLINK_SECRET: UPLINK })
  const states = new Map()
  const env = { ...WORKER_ENV, ASN_LINK: { idFromName: name => name, get: id => objectOf(id) } }
  function objectOf(tenant) {
    if (!states.has(tenant)) states.set(tenant, new AccountLink(fakeState(), env))
    return states.get(tenant)
  }
  let n = 0

  async function open(token, tenant, extra = {}) {
    const { res, server } = await accept({ fetch: req => worker.fetch(req, env) }, { 'sec-websocket-protocol': `${PROTO}, ${token}`, ...extra })
    assert.equal(res.status, 101)
    return { ws: server, object: objectOf(tenant) }
  }

  async function connect(who) {
    if (who.web) {
      await w.call('web_sessions_list', { user: who.user, web: who.web })
      const { id, tenant_id } = (await w.db.query('select n.id, n.tenant_id from relay.web_sessions s join relay.nodes n on n.id = s.node_id where s.session_id = $1', [who.web.session])).rows[0]
      return { node: id, ...await open(sign({ asn_tenant: tenant_id, asn_node: id }), tenant_id, { origin: WEB_ORIGIN }) }
    }
    const me = (await w.db.query('select id, tenant_id from relay.nodes where key_hash = $1', [sha(who.as)])).rows[0]
    const got = await handleLinkToken({ env: k => env[k], now: Date.now, limiter: { take: () => true } }, { ...me, key_hash: sha(who.as) }, false)
    return { node: me.id, ...await open((await got.json()).token, me.tenant_id) }
  }

  async function send(conn, action, { user = null, method = 'POST', query = {}, body = {}, web = null } = {}, backend = req => w.handle(req)) {
    const id = `t${++n}`
    const realFetch = globalThis.fetch
    globalThis.fetch = (url, init) => backend(new Request(url, init), init)
    try {
      return await w.watch(async () => {
        await conn.object.webSocketMessage(conn.ws, JSON.stringify({ v: 1, t: 'req', id, a: action, q: query, b: method === 'POST' ? body : null,
          ...(user ? { s: tokenOf(user, web?.session) } : {}), ...(web ? { d: web.device } : {}) }))
        const res = conn.ws.sent.map(x => JSON.parse(x)).find(x => x.id === id)
        assert.ok(res, `${action} 沒有回應`)
        assert.deepEqual([res.v, res.t, res.ok], [1, 'res', res.status >= 200 && res.status < 300])
        return { status: res.status, body: res.b }
      })
    } finally { globalThis.fetch = realFetch }
  }

  return { connect, send, open, env }
}
